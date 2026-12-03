import { and, type db, eq, isReservedSlug, schema } from "@openmonitor/db";
import type { Context } from "hono";
import { env } from "../env";
import { verifyUnlockToken } from "./unlock-token";

// Trailing dots go too: `acme.example.com.` reaches the same server and must name the same page.
function normalizeHost(host: string | undefined): string {
  return (host ?? "").trim().toLowerCase().replace(/:\d+$/, "").replace(/\.+$/, "");
}

/**
 * Pull the status page slug out of `<page>.<root-domain>`.
 *
 * Returns null for the apex, for reserved labels, for any host outside the
 * configured root, and when STATUS_PAGE_ROOT_DOMAIN is unset — so a
 * single-tenant self-host, which has no wildcard DNS, behaves as before.
 *
 * Only the first label: `a.b.openmonitor.app` is not a page. Wildcard
 * certificates cover one level, so anything deeper wasn't served by us.
 */
export function pageSlugFromHost(host: string | undefined): string | null {
  const root = env.STATUS_PAGE_ROOT_DOMAIN?.toLowerCase();
  if (!root || !host) return null;

  const normalized = normalizeHost(host);
  if (!normalized.endsWith(`.${root}`)) return null;

  const label = normalized.slice(0, -(root.length + 1));
  if (!label || label.includes(".")) return null;

  // status.example.com is the site's own host, not a tenant's page. Page
  // creation rejects these slugs, so reading one as a page only 404s it.
  if (isReservedSlug(label)) return null;

  return label;
}

const PAGE_COLUMNS = {
  id: schema.statusPages.id,
  slug: schema.statusPages.slug,
  name: schema.statusPages.name,
  workspaceId: schema.statusPages.workspaceId,
  isPublic: schema.statusPages.isPublic,
  logoUrl: schema.statusPages.logoUrl,
  iconUrl: schema.statusPages.iconUrl,
  primaryColor: schema.statusPages.primaryColor,
  customCss: schema.statusPages.customCss,
  homepageUrl: schema.statusPages.homepageUrl,
  contactUrl: schema.statusPages.contactUrl,
  showAttribution: schema.statusPages.showAttribution,
  passwordHash: schema.statusPages.passwordHash,
} as const;

const DEFAULT_PAGE_SLUG = "default";

function isPlatformHost(normalized: string): boolean {
  const root = env.STATUS_PAGE_ROOT_DOMAIN?.toLowerCase();
  return !!root && (normalized === root || normalized.endsWith(`.${root}`));
}

/**
 * Look up a status page, in order:
 *
 *   1. `host` matches a `status_pages.custom_domain`. Hosts at or under
 *      STATUS_PAGE_ROOT_DOMAIN never match: those names are the platform's, so a
 *      row claiming one must not take over the page that lives there.
 *   2. `host` is `<page>.STATUS_PAGE_ROOT_DOMAIN` — resolve that page. The slug
 *      is globally unique, so no workspace is needed to disambiguate.
 *   3. `workspaceSlug` is set — look up by (workspace.slug, page.slug).
 *   4. Otherwise by page slug alone, "default" when none was given.
 *
 * A host that names a page is that page's origin. Slugs supplied alongside it
 * must agree with it or the lookup fails, so one tenant's origin can never
 * render another tenant's page. Pass `pageSlug` only when the caller asked for
 * one; path routing is for the deployment's own host.
 */
export async function resolveStatusPage(
  conn: ReturnType<typeof db>,
  workspaceSlug: string | undefined,
  pageSlug: string | undefined,
  host?: string,
) {
  const normalized = normalizeHost(host);
  const hostPage = pageSlugFromHost(host);

  const hostMatch = hostPage
    ? eq(schema.statusPages.slug, hostPage)
    : normalized && !isPlatformHost(normalized)
      ? eq(schema.statusPages.customDomain, normalized)
      : null;

  if (hostMatch) {
    const [row] = await conn
      .select({ ...PAGE_COLUMNS, workspaceSlug: schema.workspaces.slug })
      .from(schema.statusPages)
      .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.statusPages.workspaceId))
      .where(hostMatch)
      .limit(1);
    if (row) {
      const { workspaceSlug: owner, ...page } = row;
      if (pageSlug !== undefined && pageSlug !== page.slug) return null;
      if (workspaceSlug !== undefined && workspaceSlug !== owner) return null;
      return page;
    }
    if (hostPage) return null;
  }

  if (workspaceSlug) {
    const rows = await conn
      .select(PAGE_COLUMNS)
      .from(schema.statusPages)
      .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.statusPages.workspaceId))
      .where(
        and(
          eq(schema.workspaces.slug, workspaceSlug),
          eq(schema.statusPages.slug, pageSlug ?? DEFAULT_PAGE_SLUG),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  const rows = await conn
    .select(PAGE_COLUMNS)
    .from(schema.statusPages)
    .where(eq(schema.statusPages.slug, pageSlug ?? DEFAULT_PAGE_SLUG))
    .limit(1);
  return rows[0] ?? null;
}

export type ResolvedPage = NonNullable<Awaited<ReturnType<typeof resolveStatusPage>>>;

/**
 * Pulls an unlock token from either the `Authorization: Bearer <t>` header or
 * the `?unlock=<t>` query param. The status-page server sets it as a query
 * param (simpler than threading custom headers through the api-client).
 */
export function readUnlockToken(c: Context): string | undefined {
  const auth = c.req.header("authorization");
  if (auth?.startsWith("Bearer ")) return auth.slice(7);
  return c.req.query("unlock");
}

export type PageAccess = "open" | "unlocked" | "locked" | "missing";

/** Whether this request may read `page`. Marks anything behind a password uncacheable. */
export function pageAccess(c: Context, page: ResolvedPage | null): PageAccess {
  if (!page?.isPublic) return "missing";
  if (!page.passwordHash) return "open";
  c.header("cache-control", "private, no-store");
  const token = readUnlockToken(c);
  return token && verifyUnlockToken(token, page.id, page.passwordHash) ? "unlocked" : "locked";
}

/** The JSON endpoints' denial for a page this request may not read, or null to proceed. */
export function gatePage(c: Context, page: ResolvedPage | null) {
  const access = pageAccess(c, page);
  if (access === "missing") return c.json({ error: "status page not found" }, 404);
  if (access === "locked") {
    // 401 with a discriminator the front-end can use to render the unlock UX.
    return c.json({ error: "unlock required", requiresPassword: true }, 401);
  }
  return null;
}
