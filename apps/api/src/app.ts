import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import { env } from "./env";
import { redactLogLine } from "./lib/log-line";
import { badgeRoutes } from "./routes/badges";
import { feedRoutes } from "./routes/feed";
import { heartbeatRoutes } from "./routes/heartbeats";
import { probeRoutes } from "./routes/probes";
import { statusRoutes } from "./routes/status";
import { systemRoutes } from "./routes/system";
import { unlockRoutes } from "./routes/unlock";
import { webhookRoutes } from "./routes/webhooks";

function limitBody(maxSize: number): MiddlewareHandler {
  return bodyLimit({ maxSize, onError: (c) => c.json({ error: "payload too large" }, 413) });
}

const defaultBodyLimit = limitBody(64 * 1024);
const unlockBodyLimit = limitBody(16 * 1024);
// Never read, but cron jobs attach their output to the ping and a 413 would mark the job down.
const heartbeatBodyLimit = limitBody(1024 * 1024);

const noStore: MiddlewareHandler = async (c, next) => {
  await next();
  c.header("cache-control", "no-store");
};

/**
 * The routes, with no server attached.
 *
 * Kept separate from `index.ts` so the same app can be mounted two ways: a
 * listening Node server for containers, and a request handler for serverless.
 * Nothing here may bind a port, open a long-lived connection or start a timer —
 * that's the caller's job, and the serverless caller can't do any of it.
 */
export function createApp() {
  const app = new Hono();

  app.use(logger((line) => console.log(redactLogLine(line))));
  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
        styleSrc: ["'unsafe-inline'"],
        sandbox: [],
      },
      // Badges are embedded as <img> on other origins; the default would block them.
      crossOriginResourcePolicy: "cross-origin",
      xFrameOptions: "DENY",
      referrerPolicy: "no-referrer",
      strictTransportSecurity: false,
    }),
  );
  // No includeSubDomains: the API shares a parent domain with tenant pages. Only
  // over https, since the local stack runs production mode on plain http.
  app.use(async (c, next) => {
    await next();
    const proto = c.req.header("x-forwarded-proto") ?? new URL(c.req.url).protocol;
    if (env.NODE_ENV === "production" && proto.split(",")[0]?.trim().startsWith("https")) {
      c.header("strict-transport-security", "max-age=63072000");
    }
  });
  // Reads only. Every write here is JSON or bearer-authenticated, so a browser
  // on another origin has to preflight it, and the preflight fails.
  app.use("*", cors({ origin: "*", allowMethods: ["GET", "HEAD", "OPTIONS"] }));
  app.use("*", (c, next) => {
    const path = c.req.path;
    if (path.startsWith("/v1/heartbeats/")) return heartbeatBodyLimit(c, next);
    if (path === "/v1/pages/unlock") return unlockBodyLimit(c, next);
    return defaultBodyLimit(c, next);
  });
  app.use("/v1/system/*", noStore);
  app.use("/v1/probes/*", noStore);

  app.get("/health", (c) => c.json({ ok: true, service: "api" }));
  app.get("/ready", (c) => c.json({ ok: true }));

  app.route("/", statusRoutes);
  app.route("/", probeRoutes);
  app.route("/", badgeRoutes);
  app.route("/", feedRoutes);
  app.route("/", heartbeatRoutes);
  app.route("/", unlockRoutes);
  app.route("/", webhookRoutes);
  app.route("/", systemRoutes);

  app.notFound((c) => c.json({ error: "not found" }, 404));
  app.onError((err, c) => {
    console.error("api error:", err);
    return c.json({ error: "internal error" }, 500);
  });

  return app;
}
