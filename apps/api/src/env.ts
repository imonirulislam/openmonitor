import { z } from "zod";

// Values that have shipped in this repo's examples and compose files. A secret
// anyone can read off GitHub is not one, whatever NODE_ENV says.
const PUBLISHED_PLACEHOLDERS = new Set([
  "change-me-in-production-please",
  "change-me-probe-key",
  "change-me-cron-secret-32-chars-min",
  "change-me-to-a-32-byte-random-secret",
  "build-time-placeholder-not-used-at-runtime",
  "replace_with_probe_key",
  "replace_with_32_byte_secret",
]);

function secret(min: number) {
  return z
    .string()
    .min(min)
    .refine((v) => !PUBLISHED_PLACEHOLDERS.has(v.trim().toLowerCase()), {
      message: "is a published placeholder; generate a real value (deploy/gen-secrets.sh)",
    });
}

const schema = z.object({
  DATABASE_URL: z.string().url(),
  PROBE_API_KEY: secret(8),
  // Signs status-page unlock tokens. No default: a known signing key lets
  // anyone mint a token for any password-protected page.
  PAGE_UNLOCK_SECRET: secret(32),
  /**
   * Accepted alongside PROBE_API_KEY on /v1/system/*, for a hosted scheduler
   * that sends its own secret. Vercel Cron attaches
   * `Authorization: Bearer $CRON_SECRET` and can't be told to send anything
   * else. Unset means only PROBE_API_KEY works.
   */
  CRON_SECRET: z.preprocess((v) => (v === "" ? undefined : v), secret(16).optional()),
  // Slack app signing secret for /webhooks/slack signature verification.
  // Optional — when unset, the endpoint rejects all requests.
  SLACK_SIGNING_SECRET: z.string().optional(),
  // Retention sweeper (internal scheduler). Disable by setting to "off" or 0.
  // Defaults match the standalone retention.ts script so behavior is the
  // same whether the cleanup runs from cron or the API process.
  RETENTION_ENABLED: z.union([z.literal("off"), z.literal("on")]).default("on"),
  RETENTION_RUN_DAYS: z.coerce.number().int().min(1).max(3650).default(180),
  RETENTION_EVENT_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  /**
   * Cron-style daily-of-day in 24h "HH:MM" UTC format. Default 04:00 UTC —
   * outside typical user/probe peak hours. The internal scheduler fires
   * once per day at this clock time and on process startup if the
   * previous run is missed.
   */
  RETENTION_AT_UTC: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .default("04:00"),
  /**
   * Root domain for per-workspace status pages, e.g. "openmonitor.app" so that
   * acme.openmonitor.app serves the `acme` workspace. Needs wildcard DNS and a
   * wildcard certificate. Unset disables subdomain resolution entirely, which
   * is what a single-tenant self-host wants.
   */
  STATUS_PAGE_ROOT_DOMAIN: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().min(3).optional(),
  ),
  PORT: z.coerce.number().int().positive().default(5002),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
});

export const env = schema.parse(process.env);
