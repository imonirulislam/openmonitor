import { db, eq, schema } from "@openmonitor/db";
import { Hono } from "hono";

export const heartbeatRoutes = new Hono();

const TOKEN_RE = /^[A-Za-z0-9_-]{16,80}$/;
const MIN_WRITE_INTERVAL_MS = 5000;

/**
 * Push-based heartbeat ingest. Cron jobs hit this endpoint on their normal
 * schedule (the same way they'd hit a healthcheck.io URL). Updates
 * last_ping_at and flips status to "up". The sweeper in apps/notifier flips
 * to "down" when pings go missing.
 *
 * No auth beyond the opaque token — the token is the credential. We accept
 * GET and POST so curl/wget cron one-liners are easy.
 */
heartbeatRoutes.all("/v1/heartbeats/:token", async (c) => {
  const token = c.req.param("token");
  if (c.req.method !== "GET" && c.req.method !== "POST" && c.req.method !== "HEAD") {
    return c.json({ error: "method not allowed" }, 405);
  }

  if (!TOKEN_RE.test(token)) return c.json({ error: "unknown heartbeat" }, 404);

  const conn = db();
  const [hb] = await conn
    .select({
      id: schema.heartbeatMonitors.id,
      workspaceId: schema.heartbeatMonitors.workspaceId,
      enabled: schema.heartbeatMonitors.enabled,
      currentStatus: schema.heartbeatMonitors.currentStatus,
      lastPingAt: schema.heartbeatMonitors.lastPingAt,
    })
    .from(schema.heartbeatMonitors)
    .where(eq(schema.heartbeatMonitors.token, token))
    .limit(1);

  if (!hb) return c.json({ error: "unknown heartbeat" }, 404);
  if (!hb.enabled) return c.json({ ok: true, ignored: true });

  const previousStatus = hb.currentStatus;
  const now = new Date();

  // A ping this soon after the last one changes nothing the sweeper can see.
  if (
    previousStatus === "up" &&
    hb.lastPingAt &&
    now.getTime() - hb.lastPingAt.getTime() < MIN_WRITE_INTERVAL_MS
  ) {
    return c.json({ ok: true });
  }

  await conn.transaction(async (tx) => {
    await tx
      .update(schema.heartbeatMonitors)
      .set({ lastPingAt: now, currentStatus: "up", updatedAt: now })
      .where(eq(schema.heartbeatMonitors.id, hb.id));

    // Recovery event when transitioning out of "down".
    if (previousStatus === "down") {
      await tx.insert(schema.events).values({
        workspaceId: hb.workspaceId,
        type: "monitor.recovered",
        payload: {
          monitor: { id: hb.id, slug: "(heartbeat)", name: "(heartbeat)", url: "" },
          region: "heartbeat",
          downForMs: null,
          checkedAt: now.toISOString(),
        },
      });
    }
  });

  return c.json({ ok: true });
});
