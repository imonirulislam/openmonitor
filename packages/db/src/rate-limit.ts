import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { type Database, db } from "./client";
import { affected, rows } from "./raw";

export type RateLimitResult = {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterSeconds: number;
};

const SWEEP_AFTER_SECONDS = 24 * 60 * 60;
const SWEEP_CHANCE = 0.01;

/**
 * Count one attempt against `key` and say whether it is within `limit` for the
 * current fixed window. Every call counts, allowed or not, so a caller that
 * keeps hammering stays blocked until the window rolls over.
 *
 * Callers namespace their keys ("login:<email>:<ip>"). A throttle, not a
 * lockout: never key a tight limit on something an attacker can name for a
 * victim, such as an email alone.
 */
export async function hitRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
  conn: Database = db(),
): Promise<RateLimitResult> {
  const window = Math.max(1, Math.floor(windowSeconds));
  const hashed = createHash("sha256").update(`${window}:${key}`).digest("hex");

  const result = await conn.execute(sql`
    WITH w AS (
      SELECT to_timestamp(floor(extract(epoch FROM now()) / ${window}::int) * ${window}::int) AS start
    )
    INSERT INTO rate_limit_attempts AS r (key, window_start, count)
    SELECT ${hashed}, w.start, 1 FROM w
    ON CONFLICT (key, window_start) DO UPDATE SET count = r.count + 1
    RETURNING
      r.count AS count,
      ceil(extract(epoch FROM r.window_start + ${window}::int * INTERVAL '1 second' - now()))::int
        AS retry_after
  `);
  const row = rows<{ count: number; retry_after: number }>(result)[0];
  const count = Number(row?.count ?? 1);
  const retryAfterSeconds = Math.min(window, Math.max(1, Number(row?.retry_after ?? window)));

  // Backstop for deployments where the retention sweep is not scheduled.
  if (Math.random() < SWEEP_CHANCE) {
    await sweepRateLimitAttempts(conn).catch(() => {});
  }

  return { allowed: count <= limit, count, limit, retryAfterSeconds };
}

/** Delete counters whose window started more than `olderThanSeconds` ago. */
export async function sweepRateLimitAttempts(
  conn: Database = db(),
  olderThanSeconds: number = SWEEP_AFTER_SECONDS,
): Promise<number> {
  const result = await conn.execute(sql`
    DELETE FROM rate_limit_attempts
    WHERE window_start < now() - (${Math.floor(olderThanSeconds)}::int * INTERVAL '1 second')
  `);
  return affected(result);
}
