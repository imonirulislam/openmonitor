"use server";

import { hashPagePassword } from "@openmonitor/auth/password";
import { and, db, eq, inArray, ne, schema } from "@openmonitor/db";
import { withToastRedirect } from "@openmonitor/ui";
import {
  cssColor,
  isUnderDomain,
  isUuid,
  LIMITS,
  legacySlug,
  name,
  optionalHttpUrl,
  optionalLinkUrl,
  optionalText,
  pagePassword,
  publicHostname,
  safeCss,
  uuidList,
} from "@openmonitor/validators";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { logAudit } from "~/lib/audit";
import { isOperator } from "~/lib/operator";
import { statusPageSlug } from "~/lib/resolve-entity";
import { newWorkspaceSlug, requireEditor } from "~/lib/workspace";
import { parseOrFlash } from "~/lib/zod-flash";

const SLUG_TAKEN = "That address is already taken";
const DOMAIN_TAKEN = "That domain is already in use";

/**
 * Page slugs are unique across all workspaces because each one is a subdomain.
 * The unique index is the real guard; this exists to say so readably.
 */
async function assertSlugFree(slug: string, destination: string, exceptId?: string) {
  const [taken] = await db()
    .select({ id: schema.statusPages.id })
    .from(schema.statusPages)
    .where(
      exceptId
        ? and(eq(schema.statusPages.slug, slug), ne(schema.statusPages.id, exceptId))
        : eq(schema.statusPages.slug, slug),
    )
    .limit(1);
  if (taken) {
    redirect(withToastRedirect(destination, SLUG_TAKEN, "error"));
  }
}

/** The toast for a unique-index violation on status_pages, or null for any other error. */
function uniqueViolationMessage(err: unknown): string | null {
  // Newer drizzle wraps the driver error, so the pg fields may sit on `cause`.
  for (const e of [err, (err as { cause?: unknown } | null)?.cause]) {
    if (typeof e !== "object" || e === null) continue;
    const pg = e as { code?: unknown; constraint?: unknown; constraint_name?: unknown };
    if (pg.code !== "23505") continue;
    const constraint = String(pg.constraint ?? pg.constraint_name ?? "");
    return constraint.includes("custom_domain") ? DOMAIN_TAKEN : SLUG_TAKEN;
  }
  return null;
}

function envHost(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * A custom domain wins host resolution, so it must never be an address the
 * platform itself serves: anything under the tenant root (another page's
 * `<slug>.<root>`), the root itself, or the dashboard and API hosts.
 */
function isPlatformHost(domain: string): boolean {
  const root = (process.env.STATUS_PAGE_ROOT_DOMAIN ?? "").trim().toLowerCase().replace(/^\./, "");
  const statusHost = envHost(process.env.NEXT_PUBLIC_STATUS_PAGE_URL);
  const exact = [envHost(process.env.AUTH_URL), envHost(process.env.NEXT_PUBLIC_API_URL)];
  return (
    isUnderDomain(domain, root) ||
    (statusHost !== null && isUnderDomain(domain, statusHost)) ||
    exact.includes(domain)
  );
}

const customDomainSchema = publicHostname().refine(
  (domain) => !isPlatformHost(domain),
  "That domain belongs to this platform and cannot be used as a custom domain",
);

// The slug is validated separately: a new or changed one must be a DNS label,
// while a stored one that predates that rule has to keep saving.
const writeSchema = z.object({
  name: name(),
  slug: z.string().trim(),
  description: optionalText(LIMITS.description),
  customDomain: customDomainSchema.optional(),
});

const brandingSchema = z.object({
  logoUrl: optionalHttpUrl(),
  iconUrl: optionalHttpUrl(),
  // Both land inside a <style> element on the public page. The sink escapes
  // them again, because rows saved before these rules are served as stored.
  primaryColor: cssColor().optional(),
  customCss: safeCss().optional(),
});

const linksSchema = z.object({
  homepageUrl: optionalLinkUrl(),
  contactUrl: optionalLinkUrl(),
});

const monitorSelectionSchema = z.object({
  monitorIds: uuidList().default([]),
});

function readIsPublic(formData: FormData): boolean {
  return formData.get("isPublic") === "true";
}

function pageScope(id: string, workspaceId: string) {
  return and(eq(schema.statusPages.id, id), eq(schema.statusPages.workspaceId, workspaceId));
}

export async function createStatusPage(formData: FormData) {
  const ws = await requireEditor();
  // Empty `customDomain` should be treated as undefined, not "" — Zod regex
  // would reject the empty string otherwise.
  const cd = (formData.get("customDomain") as string | null)?.trim();
  const parsed = parseOrFlash(
    writeSchema,
    {
      ...Object.fromEntries(formData),
      customDomain: cd ? cd : undefined,
    },
    "/status-pages/new",
  );
  const slug = parseOrFlash(newWorkspaceSlug(), parsed.slug, "/status-pages/new");
  const isPublic = readIsPublic(formData);
  await assertSlugFree(slug, "/status-pages/new");

  const result = await db()
    .insert(schema.statusPages)
    .values({
      workspaceId: ws.workspaceId,
      slug,
      name: parsed.name,
      description: parsed.description,
      customDomain: parsed.customDomain ?? null,
      isPublic,
    })
    .returning({ id: schema.statusPages.id })
    .catch((err: unknown) => {
      const message = uniqueViolationMessage(err);
      if (message === null) throw err;
      return message;
    });
  if (typeof result === "string") {
    redirect(withToastRedirect("/status-pages/new", result, "error"));
  }
  const [created] = result;

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "status_page.created",
    targetType: "user", // not in AuditTarget; reuse
    targetId: created?.id,
    targetLabel: parsed.name,
    metadata: { slug, isPublic },
  });

  revalidatePath("/status-pages");
  redirect(withToastRedirect(`/status-pages/${slug}`, `Created “${parsed.name}”`));
}

export async function updateStatusPage(id: string, formData: FormData) {
  const ws = await requireEditor();
  const addr = await statusPageSlug(id, ws.workspaceId);
  const cd = (formData.get("customDomain") as string | null)?.trim();
  const parsed = parseOrFlash(
    writeSchema,
    {
      ...Object.fromEntries(formData),
      customDomain: cd ? cd : undefined,
    },
    `/status-pages/${addr}`,
  );
  const slug =
    parsed.slug === addr
      ? parseOrFlash(legacySlug(), parsed.slug, `/status-pages/${addr}`)
      : parseOrFlash(newWorkspaceSlug(), parsed.slug, `/status-pages/${addr}`);
  const isPublic = readIsPublic(formData);
  await assertSlugFree(slug, `/status-pages/${addr}`, id);

  const result = await db()
    .update(schema.statusPages)
    .set({
      slug,
      name: parsed.name,
      description: parsed.description,
      customDomain: parsed.customDomain ?? null,
      isPublic,
      updatedAt: new Date(),
    })
    .where(pageScope(id, ws.workspaceId))
    .returning({ id: schema.statusPages.id })
    .catch((err: unknown) => {
      const message = uniqueViolationMessage(err);
      if (message === null) throw err;
      return message;
    });
  if (typeof result === "string") {
    redirect(withToastRedirect(`/status-pages/${addr}`, result, "error"));
  }
  if (result.length === 0) notFound();

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "status_page.updated",
    targetType: "user",
    targetId: id,
    targetLabel: parsed.name,
  });

  revalidatePath(`/status-pages/${addr}/edit`);
  revalidatePath("/status-pages");
  redirect(withToastRedirect(`/status-pages/${slug}/edit`, "Status page saved"));
}

export async function deleteStatusPage(id: string): Promise<void> {
  const ws = await requireEditor();
  if (!isUuid(id)) notFound();
  const [existing] = await db()
    .delete(schema.statusPages)
    .where(pageScope(id, ws.workspaceId))
    .returning({ name: schema.statusPages.name });
  if (!existing) notFound();

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "status_page.deleted",
    targetType: "user",
    targetId: id,
    targetLabel: existing.name,
  });

  revalidatePath("/status-pages");
  redirect(withToastRedirect("/status-pages", "Status page deleted", "info"));
}

/**
 * Set or update a status-page password. Empty input clears the password and
 * makes the page accessible without unlocking. Hashed at the page cost, below
 * the user cost: the public unlock endpoint verifies it on every attempt.
 */
const passwordSchema = z.object({
  password: pagePassword(),
});

export async function setStatusPagePassword(id: string, formData: FormData) {
  const ws = await requireEditor();
  const addr = await statusPageSlug(id, ws.workspaceId);
  const parsed = parseOrFlash(
    passwordSchema,
    Object.fromEntries(formData),
    `/status-pages/${addr}`,
  );

  const trimmed = parsed.password;
  const passwordHash = trimmed ? await hashPagePassword(trimmed) : null;

  await db()
    .update(schema.statusPages)
    .set({ passwordHash, updatedAt: new Date() })
    .where(pageScope(id, ws.workspaceId))
    .returning({ id: schema.statusPages.id })
    .then(([row]) => row ?? notFound());

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: trimmed ? "status_page.password_set" : "status_page.password_cleared",
    targetType: "user",
    targetId: id,
  });

  revalidatePath(`/status-pages/${addr}/edit`);
  redirect(
    withToastRedirect(
      `/status-pages/${addr}/edit`,
      trimmed ? "Password protection enabled" : "Password protection cleared",
      trimmed ? "success" : "info",
    ),
  );
}

/** Save branding fields (logo, icon, primary color, custom CSS). */
export async function updateStatusPageBranding(id: string, formData: FormData) {
  const ws = await requireEditor();
  const addr = await statusPageSlug(id, ws.workspaceId);
  const primaryColor = (formData.get("primaryColor") as string | null)?.trim();
  const customCss = (formData.get("customCss") as string | null) ?? "";
  const parsed = parseOrFlash(
    brandingSchema,
    {
      logoUrl: formData.get("logoUrl"),
      iconUrl: formData.get("iconUrl"),
      primaryColor: primaryColor || undefined,
      customCss: customCss.trim() ? customCss : undefined,
    },
    `/status-pages/${addr}/edit`,
  );

  await db()
    .update(schema.statusPages)
    .set({
      logoUrl: parsed.logoUrl,
      iconUrl: parsed.iconUrl,
      primaryColor: parsed.primaryColor ?? null,
      customCss: parsed.customCss ?? null,
      updatedAt: new Date(),
    })
    .where(pageScope(id, ws.workspaceId))
    .returning({ id: schema.statusPages.id })
    .then(([row]) => row ?? notFound());

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "status_page.branding_updated",
    targetType: "user",
    targetId: id,
  });

  revalidatePath(`/status-pages/${addr}/edit`);
  redirect(withToastRedirect(`/status-pages/${addr}/edit`, "Branding saved"));
}

/**
 * Toggle the footer wordmark.
 *
 * Operator-only, not admin: workspace roles come from `workspace_members`, so
 * every tenant is an admin of its own page and could quietly strip the
 * attribution off a deployment it doesn't run. Same reasoning as shared probe
 * locations — see lib/operator.ts.
 */
export async function updateStatusPageAttribution(id: string, formData: FormData) {
  const ws = await requireEditor();
  if (!isOperator(ws.email)) {
    throw new Error("forbidden: attribution is managed by the instance operator");
  }
  const addr = await statusPageSlug(id, ws.workspaceId);

  await db()
    .update(schema.statusPages)
    // See monitors.ts — an unchecked box submits nothing at all.
    .set({ showAttribution: formData.get("showAttribution") === "true", updatedAt: new Date() })
    .where(pageScope(id, ws.workspaceId))
    .returning({ id: schema.statusPages.id })
    .then(([row]) => row ?? notFound());

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "status_page.attribution_updated",
    targetType: "user",
    targetId: id,
  });
  redirect(withToastRedirect(`/status-pages/${addr}/edit`, "Attribution saved"));
}

/** Save the optional homepage + contact links. Both can be empty to hide. */
export async function updateStatusPageLinks(id: string, formData: FormData) {
  const ws = await requireEditor();
  const addr = await statusPageSlug(id, ws.workspaceId);
  const parsed = parseOrFlash(
    linksSchema,
    {
      homepageUrl: formData.get("homepageUrl"),
      contactUrl: formData.get("contactUrl"),
    },
    `/status-pages/${addr}/edit`,
  );

  await db()
    .update(schema.statusPages)
    .set({
      homepageUrl: parsed.homepageUrl,
      contactUrl: parsed.contactUrl,
      updatedAt: new Date(),
    })
    .where(pageScope(id, ws.workspaceId))
    .returning({ id: schema.statusPages.id })
    .then(([row]) => row ?? notFound());

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "status_page.links_updated",
    targetType: "user",
    targetId: id,
  });

  revalidatePath(`/status-pages/${addr}/edit`);
  redirect(withToastRedirect(`/status-pages/${addr}/edit`, "Links saved"));
}

/**
 * Replace the set of monitors visible on a status page in one transaction:
 * delete all existing links, then insert the new selection. Position follows
 * submission order; drag-drop reordering can be layered on top later.
 */
export async function setStatusPageMonitors(id: string, formData: FormData) {
  const ws = await requireEditor();
  const addr = await statusPageSlug(id, ws.workspaceId);
  const monitorIds = formData.getAll("monitorIds").map(String).filter(Boolean);
  const parsed = parseOrFlash(monitorSelectionSchema, { monitorIds }, `/status-pages/${addr}`);

  await db().transaction(async (tx) => {
    // Verify the page belongs to the workspace.
    const [page] = await tx
      .select({ id: schema.statusPages.id })
      .from(schema.statusPages)
      .where(pageScope(id, ws.workspaceId))
      .limit(1);
    if (!page) notFound();

    // Verify every selected monitor lives in this workspace and pull its
    // name/description as the seed for the page-component row (admins can
    // override later via the richer components UI).
    let monitorRows: Array<{ id: string; name: string; description: string | null }> = [];
    if (parsed.monitorIds.length > 0) {
      monitorRows = await tx
        .select({
          id: schema.monitors.id,
          name: schema.monitors.name,
          description: schema.monitors.description,
        })
        .from(schema.monitors)
        .where(
          and(
            inArray(schema.monitors.id, parsed.monitorIds),
            eq(schema.monitors.workspaceId, ws.workspaceId),
          ),
        );
      if (monitorRows.length !== parsed.monitorIds.length) {
        throw new Error("forbidden: monitor not in workspace");
      }
    }

    // Replace ONLY the monitor-typed components — static components have
    // their own lifecycle and shouldn't be wiped by this checkbox list.
    await tx
      .delete(schema.pageComponents)
      .where(
        and(eq(schema.pageComponents.statusPageId, id), eq(schema.pageComponents.type, "monitor")),
      );

    if (parsed.monitorIds.length > 0) {
      const byId = new Map(monitorRows.map((m) => [m.id, m]));
      await tx.insert(schema.pageComponents).values(
        parsed.monitorIds.map((monitorId, position) => {
          const m = byId.get(monitorId);
          return {
            statusPageId: id,
            workspaceId: ws.workspaceId,
            type: "monitor" as const,
            monitorId,
            name: m?.name ?? "",
            description: m?.description ?? null,
            position,
          };
        }),
      );
    }
  });

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "status_page.monitors_updated",
    targetType: "user",
    targetId: id,
    metadata: { count: parsed.monitorIds.length },
  });

  revalidatePath(`/status-pages/${addr}/components`);
  redirect(
    withToastRedirect(
      `/status-pages/${addr}/components`,
      `Updated components (${parsed.monitorIds.length} selected)`,
    ),
  );
}
