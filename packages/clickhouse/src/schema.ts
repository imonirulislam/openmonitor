import { createClient } from "@clickhouse/client";

/**
 * Schema for the probe-results table.
 *
 * Applied with `CREATE ... IF NOT EXISTS` rather than a numbered migration
 * chain like Postgres has. There is one table, it's append-only, and nothing
 * references it — so the interesting migrations (backfills, constraint changes,
 * renames) don't arise. If that stops being true, add a proper chain rather
 * than growing this.
 *
 * Design notes, since each choice is load-bearing for the storage numbers:
 *
 * - `ORDER BY (monitor_id, region, checked_at)` matches every read: all four
 *   are "one monitor, a time range, grouped". It also sorts equal values
 *   adjacently, which is what lets the codecs work.
 * - `Delta` on `checked_at` because probes arrive at a fixed interval, so the
 *   deltas are a constant and compress to almost nothing.
 * - `T64` on the latency integers — it transposes the bit planes of a block of
 *   integers, which pays off when values share high-order bits, as latencies
 *   in milliseconds do.
 * - `LowCardinality(String)` for `region`: stored as a dictionary index, so a
 *   region name costs ~0.006 bytes/row however long it is.
 * - `PARTITION BY toYYYYMM` so the TTL drops whole parts instead of rewriting
 *   them.
 */
export const MONITOR_RUNS_DDL = (retentionDays: number) => `
CREATE TABLE IF NOT EXISTS monitor_runs
(
  monitor_id          UUID,
  workspace_id        UUID,
  region              LowCardinality(String),
  status              Enum8('up' = 1, 'degraded' = 2, 'down' = 3, 'unknown' = 4),
  status_code         UInt16 CODEC(T64, ZSTD(1)),
  latency_ms          UInt32 CODEC(T64, ZSTD(1)),
  latency_dns_ms      UInt32 CODEC(T64, ZSTD(1)),
  latency_connect_ms  UInt32 CODEC(T64, ZSTD(1)),
  latency_tls_ms      UInt32 CODEC(T64, ZSTD(1)),
  latency_ttfb_ms     UInt32 CODEC(T64, ZSTD(1)),
  latency_transfer_ms UInt32 CODEC(T64, ZSTD(1)),
  error               String CODEC(ZSTD(3)),
  checked_at          DateTime CODEC(Delta, ZSTD(1))
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(checked_at)
ORDER BY (monitor_id, region, checked_at)
TTL checked_at + INTERVAL ${retentionDays} DAY
`;

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function ident(value: string, name: string): string {
  if (!IDENT_RE.test(value)) throw new Error(`${name} must match ${IDENT_RE}`);
  return value;
}

const sqlString = (value: string) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

function chDatabase(): string {
  return ident(process.env.CLICKHOUSE_DATABASE || "openmonitor", "CLICKHOUSE_DATABASE");
}

/**
 * The account that may run DDL and manage users: migrate and the seed only.
 *
 * Without CLICKHOUSE_ADMIN_USER the app account doubles as the admin, which is
 * how every deployment ran before the split and still works.
 */
function adminAuth(): { username: string; password: string } {
  const admin = process.env.CLICKHOUSE_ADMIN_USER;
  if (admin) return { username: admin, password: process.env.CLICKHOUSE_ADMIN_PASSWORD ?? "" };
  return {
    username: process.env.CLICKHOUSE_USER || "default",
    password: process.env.CLICKHOUSE_PASSWORD ?? "",
  };
}

/**
 * Create the database and table if they aren't there, and the least-privilege
 * app account when CLICKHOUSE_ADMIN_USER names a separate admin.
 *
 * Idempotent, so the migrate step can run it on every deploy. Retention is a
 * TTL clause rather than a sweep job: ClickHouse drops expired parts during
 * background merges, which is why there's no cron entry for this table.
 */
export async function ensureSchema(url: string, retentionDays = 180): Promise<void> {
  const database = chDatabase();
  const auth = adminAuth();

  // Two clients on purpose. The HTTP interface resolves `database` before it
  // runs anything, so a client scoped to a database that doesn't exist yet
  // fails on the statement that would have created it. Bootstrap through
  // `default`, then reconnect to do the rest.
  const bootstrap = createClient({ url, database: "default", ...auth });
  try {
    await bootstrap.command({ query: `CREATE DATABASE IF NOT EXISTS ${database}` });
  } finally {
    await bootstrap.close();
  }

  const client = createClient({ url, database, ...auth });
  try {
    await client.command({ query: MONITOR_RUNS_DDL(retentionDays) });
    await ensureAppUser(client, database, auth.username);
  } finally {
    await client.close();
  }
}

type AdminClient = ReturnType<typeof createClient>;

/**
 * SELECT and INSERT on monitor_runs, nothing else: no DDL, no DELETE, no other
 * database. Nothing the apps run needs more — retention is the table's TTL.
 */
async function ensureAppUser(client: AdminClient, database: string, adminUser: string) {
  const appUser = process.env.CLICKHOUSE_USER;
  if (!process.env.CLICKHOUSE_ADMIN_USER || !appUser || appUser === adminUser) {
    console.warn(
      "ClickHouse: the apps share the admin account. Set CLICKHOUSE_ADMIN_USER/CLICKHOUSE_ADMIN_PASSWORD " +
        "for migrate and a different CLICKHOUSE_USER/CLICKHOUSE_PASSWORD for the apps to split them.",
    );
    return;
  }
  const password = process.env.CLICKHOUSE_PASSWORD;
  if (!password) throw new Error(`CLICKHOUSE_PASSWORD must be set to create ${appUser}`);

  const user = ident(appUser, "CLICKHOUSE_USER");
  const identified = `IDENTIFIED WITH sha256_password BY ${sqlString(password)}`;
  await client.command({ query: `CREATE USER IF NOT EXISTS ${user} ${identified}` });
  // Second statement so a rotated CLICKHOUSE_PASSWORD takes effect on the next migrate.
  await client.command({ query: `ALTER USER ${user} ${identified}` });
  await client.command({ query: `GRANT SELECT, INSERT ON ${database}.monitor_runs TO ${user}` });
  console.log(`ClickHouse app user ${user}: SELECT, INSERT on ${database}.monitor_runs.`);
}

/**
 * Remove one region's rows for the given monitors. Runs as the admin account:
 * the app account has no DELETE. The seed is the only caller.
 */
export async function deleteRunsFor(monitorIds: string[], region: string): Promise<void> {
  if (monitorIds.length === 0) return;
  const url = process.env.CLICKHOUSE_URL;
  if (!url) throw new Error("CLICKHOUSE_URL must be set");
  const client = createClient({ url, database: chDatabase(), ...adminAuth() });
  try {
    await client.command({
      query:
        "ALTER TABLE monitor_runs DELETE WHERE monitor_id IN {monitorIds:Array(UUID)} AND region = {region:String}",
      query_params: { monitorIds, region },
      clickhouse_settings: { mutations_sync: "2" },
    });
  } finally {
    await client.close();
  }
}
