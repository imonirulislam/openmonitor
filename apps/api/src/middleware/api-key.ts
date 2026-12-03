import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

/**
 * Bearer-token auth against one or more accepted keys.
 *
 * More than one because the operational endpoints have two legitimate callers
 * with separate lifecycles: the dashboard's System page uses `PROBE_API_KEY`,
 * and a hosted scheduler sends whatever secret it was configured with — Vercel
 * Cron, for instance, attaches `Authorization: Bearer $CRON_SECRET` itself and
 * offers no way to change that. Rotating one shouldn't take the other down.
 *
 * Empty entries are dropped, so an unset secret grants nothing rather than
 * matching a caller that sends no token.
 */
export function apiKeyAuth(expected: string | Array<string | undefined>): MiddlewareHandler {
  const keys = (Array.isArray(expected) ? expected : [expected])
    .filter((k): k is string => typeof k === "string" && k.length > 0)
    .map(digest);

  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const presented = digest(token);
    // Every key is compared, so timing doesn't say which one matched.
    const matched = keys.map((k) => timingSafeEqual(presented, k)).some(Boolean);
    if (!token || !matched) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  };
}

// Digests are equal length whatever the inputs, so the comparison leaks no key length.
function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}
