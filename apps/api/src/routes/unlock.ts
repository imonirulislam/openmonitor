import { zValidator } from "@hono/zod-validator";
import { verifyPassword } from "@openmonitor/auth/password";
import { db, hitRateLimit } from "@openmonitor/db";
import { hostWithPort, LIMITS, legacySlug } from "@openmonitor/validators";
import { Hono } from "hono";
import { z } from "zod";
import { resolveStatusPage } from "../lib/resolve-page";
import { mintUnlockToken } from "../lib/unlock-token";

export const unlockRoutes = new Hono();

const ATTEMPTS_PER_WINDOW = 30;
const WINDOW_SECONDS = 60;

const unlockSchema = z.object({
  workspace: legacySlug().optional(),
  page: legacySlug().optional(),
  host: hostWithPort().optional(),
  password: z.string().min(1).max(LIMITS.passwordMax),
});

/**
 * Verify a status-page password and mint an unlock token. The status-page
 * front-end sets the returned token as a cookie and forwards it on
 * subsequent calls to /v1/status.
 *
 * Throttled per page, not per caller: the real caller is the status-page
 * server, so every visitor arrives from one address. It is a throttle and not a
 * lockout — a lockout would let anyone shut real visitors out of a page.
 */
unlockRoutes.post(
  "/v1/pages/unlock",
  zValidator("json", unlockSchema, (result, c) => {
    if (!result.success) return c.json({ error: "invalid request" }, 400);
  }),
  async (c) => {
    c.header("cache-control", "no-store");
    const body = c.req.valid("json");
    const conn = db();
    const page = await resolveStatusPage(conn, body.workspace, body.page, body.host);
    if (!page?.isPublic) return c.json({ error: "page not found" }, 404);
    if (!page.passwordHash) return c.json({ ok: true, protected: false });

    // Counted before the hash runs, and only for pages that exist, so guessing
    // costs the caller a window and unknown pages cost the table nothing.
    const limit = await hitRateLimit(
      `unlock:${page.id}`,
      ATTEMPTS_PER_WINDOW,
      WINDOW_SECONDS,
      conn,
    );
    if (!limit.allowed) {
      c.header("retry-after", String(limit.retryAfterSeconds));
      return c.json({ error: "too many attempts" }, 429);
    }

    const password = body.password.trim();
    const ok = password.length > 0 && (await verifyPassword(page.passwordHash, password));
    if (!ok) return c.json({ ok: false }, 401);

    return c.json({
      ok: true,
      protected: true,
      token: mintUnlockToken(page.id, page.passwordHash),
    });
  },
);
