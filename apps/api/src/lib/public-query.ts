import { zValidator } from "@hono/zod-validator";
import { hostWithPort, LIMITS, legacySlug } from "@openmonitor/validators";
import { z } from "zod";

const MAX_SLUGS = 200;

function blankToUndefined(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

function optional<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess(blankToUndefined, schema.optional());
}

// Out-of-range and non-numeric values fall back rather than 400: the window is a
// display preference, and older clients ask for more than the cap.
function boundedInt(min: number, max: number, fallback: number) {
  return z
    .string()
    .max(16)
    .optional()
    .transform((raw) => {
      const n = raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
      return Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), min), max) : fallback;
    });
}

/** A zone ClickHouse will accept, in canonical spelling; anything else reads as UTC. */
export function safeTimeZone(tz: string | undefined): string {
  if (!tz || tz.length > 64 || !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(tz)) return "UTC";
  try {
    return new Intl.DateTimeFormat("en", { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}

export const slugParam = legacySlug();

/** A Host header to resolve a page by, or undefined when it is not a usable host. */
export function safeHost(host: string | undefined): string | undefined {
  const parsed = hostWithPort().safeParse(host);
  return parsed.success ? parsed.data : undefined;
}

/** Query parameters shared by every public read endpoint. */
export const publicScopeQuery = z.object({
  workspace: optional(legacySlug()),
  page: optional(legacySlug()),
  statusPage: optional(legacySlug()),
  host: optional(hostWithPort()),
  days: boundedInt(1, 180, 90),
  hours: boundedInt(1, 168, 24),
  tz: z.string().optional().transform(safeTimeZone),
  // Over-long lists are refused, not truncated: a truncated list blanks rows with no error.
  slugs: z
    .string()
    .max(MAX_SLUGS * (LIMITS.slugLegacy + 1))
    .optional()
    .transform((raw) => [
      ...new Set(
        (raw ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ])
    .pipe(z.array(legacySlug()).max(MAX_SLUGS)),
  unlock: z.string().max(512).optional(),
  style: z.string().max(16).optional(),
});

export type PublicScopeQuery = z.infer<typeof publicScopeQuery>;

/** The page slug the caller asked for, or undefined when it named none. */
export function requestedPage(q: Pick<PublicScopeQuery, "page" | "statusPage">) {
  return q.page ?? q.statusPage;
}

export const publicQuery = zValidator("query", publicScopeQuery, (result, c) => {
  if (!result.success) return c.json({ error: "invalid query" }, 400);
});
