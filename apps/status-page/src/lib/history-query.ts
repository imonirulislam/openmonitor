import { LIMITS, legacySlug } from "@openmonitor/validators";

export const MAX_HISTORY_SLUGS = 200;

export type HistoryQuery = {
  workspace?: string;
  page?: string;
  tz: string;
  slugs: string[];
};

// Names only: Intl also takes offsets like "+06:00", which the stores do not.
const TZ_RE = /^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+)*$/;

function timeZone(raw: string | null): string | null {
  if (!raw || raw.length > 64 || !TZ_RE.test(raw)) return null;
  try {
    return new Intl.DateTimeFormat("en", { timeZone: raw }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

function optionalSlug(raw: string | null): string | undefined | null {
  if (raw === null || raw === "") return undefined;
  const parsed = legacySlug().safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * The browser's history refetch, or null when any part of it is not a value the
 * page itself could have sent. Nothing here picks the upstream host or path.
 */
export function parseHistoryQuery(params: URLSearchParams): HistoryQuery | null {
  const workspace = optionalSlug(params.get("workspace"));
  const page = optionalSlug(params.get("page"));
  const tz = timeZone(params.get("tz"));
  if (workspace === null || page === null || tz === null) return null;

  const rawSlugs = params.get("slugs") ?? "";
  if (rawSlugs.length > MAX_HISTORY_SLUGS * (LIMITS.slugLegacy + 1)) return null;
  const slugs = [...new Set(rawSlugs.split(",").filter(Boolean))];
  if (slugs.length === 0 || slugs.length > MAX_HISTORY_SLUGS) return null;
  const slug = legacySlug();
  const parsedSlugs: string[] = [];
  for (const s of slugs) {
    const parsed = slug.safeParse(s);
    if (!parsed.success || parsed.data !== s) return null;
    parsedSlugs.push(parsed.data);
  }

  return { workspace, page, tz, slugs: parsedSlugs };
}
