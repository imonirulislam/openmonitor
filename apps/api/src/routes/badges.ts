import { uptimeSince } from "@openmonitor/clickhouse";
import { and, db, eq, schema } from "@openmonitor/db";
import { type Context, Hono } from "hono";
import { publicQuery, requestedPage, safeHost, slugParam } from "../lib/public-query";
import { pageAccess, resolveStatusPage } from "../lib/resolve-page";

export const badgeRoutes = new Hono();

/**
 * Public SVG badges — drop into READMEs or Confluence with
 *   <img src="https://status.example.com/v1/monitors/<slug>/badge.svg">
 *
 * `style=` switches between:
 *   - "uptime" (default): label "uptime" / value "99.92% (90d)"
 *   - "status":           label monitor name / value current status
 *
 * Resolution mirrors the rest of the public API: ?host wins (custom_domain),
 * then ?workspace=&page= explicit pair, then unambiguous slug-only fallback.
 *
 * A password-protected page gets a neutral "private" badge whoever asks: a
 * badge is an image URL pasted into public places, so it carries no data.
 */
badgeRoutes.get("/v1/monitors/:slug/badge.svg", publicQuery, async (c) => {
  const parsedSlug = slugParam.safeParse(c.req.param("slug"));
  if (!parsedSlug.success) return svg(c, badgeSvg("monitor", "not found", "neutral"));
  const slug = parsedSlug.data;
  const q = c.req.valid("query");
  const style = q.style === "status" ? "status" : "uptime";
  const host = q.host ?? safeHost(c.req.header("host"));
  const conn = db();

  const page = await resolveStatusPage(conn, q.workspace, requestedPage(q), host);
  const access = pageAccess(c, page);
  if (!page || access === "missing") return svg(c, badgeSvg("monitor", "not found", "neutral"));
  if (access !== "open") return privateSvg(c, badgeSvg("monitor", "private", "neutral"));

  const [monitor] = await conn
    .select({
      id: schema.monitors.id,
      slug: schema.monitors.slug,
      name: schema.monitors.name,
      currentStatus: schema.monitors.currentStatus,
    })
    .from(schema.monitors)
    .innerJoin(schema.pageComponents, eq(schema.pageComponents.monitorId, schema.monitors.id))
    .where(
      and(
        eq(schema.monitors.slug, slug),
        eq(schema.monitors.workspaceId, page.workspaceId),
        eq(schema.pageComponents.statusPageId, page.id),
      ),
    )
    .limit(1);

  if (!monitor) return svg(c, badgeSvg("monitor", "not found", "neutral"));

  if (style === "status") {
    const tone = statusToTone(monitor.currentStatus);
    return svg(c, badgeSvg(monitor.name, statusLabel(monitor.currentStatus), tone));
  }

  // Uptime over last 90d.
  const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  const { total, ok } = await uptimeSince(monitor.id, since);
  if (total === 0) return svg(c, badgeSvg("uptime", "no data", "neutral"));
  const uptime = (ok / total) * 100;
  const tone = uptime >= 99.5 ? "good" : uptime >= 95 ? "warn" : "bad";
  return svg(c, badgeSvg("uptime", `${uptime.toFixed(2)}% (90d)`, tone));
});

/** Aggregate page badge — shows worst monitor status across the page. */
badgeRoutes.get("/v1/status-pages/:pageSlug/badge.svg", publicQuery, async (c) => {
  const pageSlug = slugParam.safeParse(c.req.param("pageSlug"));
  if (!pageSlug.success) return svg(c, badgeSvg("status", "not found", "neutral"));
  const q = c.req.valid("query");
  const host = q.host ?? safeHost(c.req.header("host"));
  const conn = db();

  const page = await resolveStatusPage(conn, q.workspace, pageSlug.data, host);
  const access = pageAccess(c, page);
  if (!page || access === "missing") return svg(c, badgeSvg("status", "not found", "neutral"));
  if (access !== "open") return privateSvg(c, badgeSvg("status", "private", "neutral"));

  const monitors = await conn
    .select({ status: schema.monitors.currentStatus })
    .from(schema.pageComponents)
    .innerJoin(schema.monitors, eq(schema.monitors.id, schema.pageComponents.monitorId))
    .where(and(eq(schema.pageComponents.statusPageId, page.id), eq(schema.monitors.enabled, true)));

  const overall = computeOverall(monitors.map((m) => m.status));
  return svg(c, badgeSvg("status", statusLabel(overall), statusToTone(overall)));
});

// -------- helpers --------

type Tone = "good" | "warn" | "bad" | "neutral";

const TONE_HEX: Record<Tone, string> = {
  good: "#22c55e", // green
  warn: "#f59e0b", // amber
  bad: "#ef4444", // red
  neutral: "#6b7280", // gray
};

function statusToTone(status: string): Tone {
  if (status === "up") return "good";
  if (status === "degraded") return "warn";
  if (status === "down") return "bad";
  return "neutral";
}

function statusLabel(status: string): string {
  if (status === "up") return "operational";
  if (status === "degraded") return "degraded";
  if (status === "down") return "down";
  return "unknown";
}

function computeOverall(statuses: string[]): string {
  if (statuses.length === 0) return "unknown";
  if (statuses.includes("down")) return "down";
  if (statuses.includes("degraded")) return "degraded";
  if (statuses.every((s) => s === "up")) return "up";
  return "unknown";
}

/**
 * Renders a shields.io-style two-segment badge. We measure text width with a
 * cheap heuristic (~6.5px per char at 11px sans-serif) — close enough that the
 * badge looks balanced across short/long values without pulling in a font
 * metrics library.
 */
const MAX_LABEL_CHARS = 40;

function clipLabel(s: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes
  const chars = Array.from(s.replace(/[\u0000-\u001F\u007F]/g, " ")); // oxlint-disable-line no-control-regex
  return chars.length > MAX_LABEL_CHARS
    ? `${chars.slice(0, MAX_LABEL_CHARS - 1).join("")}…`
    : chars.join("");
}

function badgeSvg(rawLabel: string, value: string, tone: Tone): string {
  const label = clipLabel(rawLabel);
  const labelW = Math.ceil(label.length * 6.5) + 14;
  const valueW = Math.ceil(value.length * 6.5) + 14;
  const totalW = labelW + valueW;
  const valueColor = TONE_HEX[tone];
  const escape = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="20" role="img" aria-label="${escape(label)}: ${escape(value)}">
  <linearGradient id="s" x2="0" y2="100%">
    <stop offset="0" stop-color="#bbb" stop-opacity=".1"/>
    <stop offset="1" stop-opacity=".1"/>
  </linearGradient>
  <clipPath id="r"><rect width="${totalW}" height="20" rx="3" fill="#fff"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${labelW}" height="20" fill="#555"/>
    <rect x="${labelW}" width="${valueW}" height="20" fill="${valueColor}"/>
    <rect width="${totalW}" height="20" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
    <text x="${labelW / 2}" y="15" fill="#010101" fill-opacity=".3">${escape(label)}</text>
    <text x="${labelW / 2}" y="14">${escape(label)}</text>
    <text x="${labelW + valueW / 2}" y="15" fill="#010101" fill-opacity=".3">${escape(value)}</text>
    <text x="${labelW + valueW / 2}" y="14">${escape(value)}</text>
  </g>
</svg>`;
}

function svg(c: Context, body: string) {
  c.header("content-type", "image/svg+xml; charset=utf-8");
  // Public-cacheable for 60s. Badges don't need to be live-accurate; trading
  // freshness for protecting the DB if a popular README hits us hard.
  c.header("cache-control", "public, max-age=60, s-maxage=60");
  return c.body(body);
}

function privateSvg(c: Context, body: string) {
  c.header("content-type", "image/svg+xml; charset=utf-8");
  c.header("cache-control", "private, no-store");
  return c.body(body);
}
