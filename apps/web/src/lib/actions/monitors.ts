"use server";

import {
  and,
  assertion as assertionSchema,
  db,
  eq,
  inArray,
  isNull,
  monitorKinds,
  or,
  REGION_POLICIES,
  schema,
} from "@openmonitor/db";
import { withToastRedirect } from "@openmonitor/ui";
import {
  dnsName,
  hostPort,
  isUuid,
  LIMITS,
  legacySlug,
  name,
  optionalText,
  parseHostPort,
  requestBody,
  requestHeaders,
  safeHttpUrl,
  uuidList,
} from "@openmonitor/validators";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { logAudit } from "~/lib/audit";
import { monitorSlug } from "~/lib/resolve-entity";
import { requireEditor } from "~/lib/workspace";
import { parseOrFlash } from "~/lib/zod-flash";

// HTML checkboxes don't submit a value when unchecked, so the field is
// missing from FormData entirely. We can't rely on Zod's default(true) — it
// would fire for both "field absent because unchecked" and "field absent
// because not in form", and we need to distinguish unchecked-->false.
// Read `enabled` separately via formData.get() before parsing the rest.
function readEnabled(formData: FormData): boolean {
  return formData.get("enabled") === "true";
}

/**
 * Master config schema. Mirrors the form shape — the form posts a single
 * `payload` JSON field carrying all of these fields. Per-kind required-fields
 * are enforced by `superRefine` since Zod's discriminated-union doesn't combine
 * neatly with shared keys (slug/name/headers/etc).
 */
const configSchema = z
  .object({
    slug: legacySlug({ min: 2 }),
    name: name(),
    description: optionalText(LIMITS.description),
    kind: z.enum(monitorKinds),
    active: z.boolean().default(true),
    url: z.string().trim().max(LIMITS.url).optional().default(""),
    method: z.enum(["GET", "POST", "HEAD", "PUT", "DELETE", "PATCH"]).optional().default("GET"),
    headers: requestHeaders().default([]),
    body: requestBody().optional().default(""),
    hostPort: hostPort().optional().default(""),
    dnsHost: z.string().trim().max(LIMITS.hostname).optional().default(""),
    followRedirects: z.boolean().default(true),
    assertions: z.array(assertionSchema).max(LIMITS.assertionCount).default([]),
    // probe_locations this monitor is probed from. Not a monitor column —
    // persisted into probe_location_monitors by syncProbeLocations().
    probeLocationIds: uuidList(LIMITS.probeLocationIds).default([]),
    regionPolicy: z.enum(REGION_POLICIES).default("any"),
  })
  .superRefine((v, ctx) => {
    if (v.kind === "http") {
      if (safeHttpUrl(v.url) === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Enter a full http:// or https:// URL without credentials",
          path: ["url"],
        });
      }
    } else if (v.kind === "tcp") {
      if (!v.hostPort) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Host:Port is required",
          path: ["hostPort"],
        });
      } else if (parseHostPort(v.hostPort) === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Expected host:port (e.g. example.com:443)",
          path: ["hostPort"],
        });
      }
    } else if (v.kind === "dns") {
      if (!v.dnsHost) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "URI is required",
          path: ["dnsHost"],
        });
      } else if (!dnsName().safeParse(v.dnsHost).success) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Enter a DNS name such as example.com",
          path: ["dnsHost"],
        });
      }
    }
  });

const responseTimeSchema = z.object({
  degradedAfterMs: z
    .union([z.coerce.number().int().min(0).max(120_000), z.literal("").transform(() => undefined)])
    .optional(),
  timeoutMs: z.coerce.number().int().min(500).max(120_000),
});

/**
 * Map the form payload to the actual DB columns. Empty/per-kind-disallowed
 * fields are nulled so we don't carry stale TCP host on an HTTP monitor.
 */
function configToColumns(parsed: z.infer<typeof configSchema>) {
  const base = {
    slug: parsed.slug,
    name: parsed.name,
    description: parsed.description,
    kind: parsed.kind,
    headers: parsed.headers,
    assertions: parsed.assertions,
    followRedirects: parsed.followRedirects,
    regionPolicy: parsed.regionPolicy,
    enabled: parsed.active,
  } as const;
  if (parsed.kind === "http") {
    return {
      ...base,
      url: safeHttpUrl(parsed.url),
      method: parsed.method ?? "GET",
      body: parsed.body?.trim() ? parsed.body : null,
      host: null,
      port: null,
    };
  }
  if (parsed.kind === "tcp") {
    const hp = parseHostPort(parsed.hostPort)!; // validated upstream
    return {
      ...base,
      url: null,
      method: null,
      body: null,
      host: hp.host,
      port: hp.port,
    };
  }
  // dns
  return {
    ...base,
    url: null,
    method: null,
    body: null,
    host: parsed.dnsHost,
    port: null,
  };
}

/**
 * Scope all monitor reads/writes to the current workspace. The combination
 * `(monitor_id, workspace_id)` ensures a malicious or buggy client can't pass
 * a UUID belonging to another workspace.
 */
function monitorScope(id: string, workspaceId: string) {
  return and(eq(schema.monitors.id, id), eq(schema.monitors.workspaceId, workspaceId));
}

/**
 * Parse the JSON `payload` field posted by the new RHF MonitorConfigForm.
 * `parseOrFlash` redirects with a toast on failure.
 */
function parseConfigPayload(formData: FormData, destination: string) {
  const raw = formData.get("payload");
  let json: unknown = {};
  if (typeof raw === "string") {
    try {
      json = JSON.parse(raw);
    } catch {
      redirect(withToastRedirect(destination, "Invalid form payload", "error"));
    }
  }
  return parseOrFlash(configSchema, json, destination);
}

/**
 * Replaces a monitor's probe-location assignments. Accepts shared locations
 * (workspace_id IS NULL) plus this workspace's own private ones, so a poisoned
 * payload can't attach another tenant's private location. Checks the monitor
 * itself too: the join table carries no workspace, so the delete below would
 * otherwise clear any monitor's assignments.
 */
async function syncProbeLocations(
  tx: Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0],
  monitorId: string,
  workspaceId: string,
  requestedIds: string[],
) {
  const [owned] = await tx
    .select({ id: schema.monitors.id })
    .from(schema.monitors)
    .where(monitorScope(monitorId, workspaceId))
    .limit(1);
  if (!owned) throw new Error("monitor not found");

  const selectable = await tx
    .select({ id: schema.probeLocations.id })
    .from(schema.probeLocations)
    .where(
      or(
        isNull(schema.probeLocations.workspaceId),
        eq(schema.probeLocations.workspaceId, workspaceId),
      ),
    );
  const allowed = new Set(selectable.map((l) => l.id));
  const toAssign = requestedIds.filter((id) => allowed.has(id));

  await tx
    .delete(schema.probeLocationMonitors)
    .where(eq(schema.probeLocationMonitors.monitorId, monitorId));
  if (toAssign.length > 0) {
    await tx
      .insert(schema.probeLocationMonitors)
      .values(toAssign.map((probeLocationId) => ({ probeLocationId, monitorId })));
  }
}

export async function createMonitor(formData: FormData) {
  const ws = await requireEditor();
  const parsed = parseConfigPayload(formData, "/monitors/new");
  const cols = configToColumns(parsed);
  const created = await db().transaction(async (tx) => {
    const [row] = await tx
      .insert(schema.monitors)
      .values({
        workspaceId: ws.workspaceId,
        ...cols,
      })
      .returning({ id: schema.monitors.id, slug: schema.monitors.slug });
    if (row) {
      await syncProbeLocations(tx, row.id, ws.workspaceId, parsed.probeLocationIds);
    }
    return row;
  });
  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "monitor.created",
    targetType: "monitor",
    targetId: created?.id,
    targetLabel: parsed.name,
    metadata: { slug: parsed.slug, kind: parsed.kind },
  });
  revalidatePath("/monitors");
  if (created) {
    // Land on the edit page so the user can configure response-time + schedule.
    redirect(withToastRedirect(`/monitors/${created.slug}/edit`, `Created “${parsed.name}”`));
  }
  redirect(withToastRedirect("/monitors", `Created “${parsed.name}”`));
}

/**
 * Replace the General slice of an existing monitor — name, kind-specific
 * fields, headers, body, assertions, and the active toggle. Schedule and
 * response-time live on their own actions.
 */
export async function updateMonitorConfig(id: string, formData: FormData) {
  const ws = await requireEditor();
  const addr = await monitorSlug(id, ws.workspaceId);
  const parsed = parseConfigPayload(formData, `/monitors/${addr}/edit`);
  const cols = configToColumns(parsed);
  await db().transaction(async (tx) => {
    const [updated] = await tx
      .update(schema.monitors)
      .set({
        ...cols,
        updatedAt: new Date(),
      })
      .where(monitorScope(id, ws.workspaceId))
      .returning({ id: schema.monitors.id });
    if (!updated) notFound();
    await syncProbeLocations(tx, id, ws.workspaceId, parsed.probeLocationIds);
  });
  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "monitor.updated.config",
    targetType: "monitor",
    targetId: id,
    targetLabel: parsed.name,
    metadata: { kind: parsed.kind, assertions: parsed.assertions.length },
  });
  revalidatePath(`/monitors/${addr}`);
  redirect(withToastRedirect(`/monitors/${parsed.slug}/edit`, "Configuration saved"));
}

export async function updateMonitorResponseTime(id: string, formData: FormData) {
  const ws = await requireEditor();
  const addr = await monitorSlug(id, ws.workspaceId);
  const raw = formData.get("payload");
  let json: unknown = {};
  if (typeof raw === "string") {
    try {
      json = JSON.parse(raw);
    } catch {
      redirect(withToastRedirect(`/monitors/${addr}/edit`, "Invalid form payload", "error"));
    }
  }
  const parsed = parseOrFlash(responseTimeSchema, json, `/monitors/${addr}/edit`);
  const [updated] = await db()
    .update(schema.monitors)
    .set({
      degradedAfterMs: parsed.degradedAfterMs ?? null,
      timeoutMs: parsed.timeoutMs,
      updatedAt: new Date(),
    })
    .where(monitorScope(id, ws.workspaceId))
    .returning({ name: schema.monitors.name });
  if (!updated) notFound();
  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "monitor.updated.response_time",
    targetType: "monitor",
    targetId: id,
    targetLabel: updated.name,
    metadata: { degradedAfterMs: parsed.degradedAfterMs ?? null, timeoutMs: parsed.timeoutMs },
  });
  revalidatePath(`/monitors/${addr}`);
  redirect(withToastRedirect(`/monitors/${addr}/edit`, "Response time saved"));
}

export async function deleteMonitor(id: string) {
  const ws = await requireEditor();
  if (!isUuid(id)) notFound();
  const [deleted] = await db()
    .delete(schema.monitors)
    .where(monitorScope(id, ws.workspaceId))
    .returning({ name: schema.monitors.name });
  if (!deleted) notFound();
  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "monitor.deleted",
    targetType: "monitor",
    targetId: id,
    targetLabel: deleted.name,
  });
  revalidatePath("/monitors");
  redirect(withToastRedirect("/monitors", "Monitor deleted", "info"));
}

/**
 * Toggle a monitor's enabled flag. Used by the row 3-dot menu and the bulk
 * action toolbar. Returns toast on the listing page either way.
 */
export async function toggleMonitorEnabled(id: string, next: boolean) {
  const ws = await requireEditor();
  if (!isUuid(id) || typeof next !== "boolean") notFound();
  const [updated] = await db()
    .update(schema.monitors)
    .set({ enabled: next, updatedAt: new Date() })
    .where(monitorScope(id, ws.workspaceId))
    .returning({ name: schema.monitors.name });
  if (!updated) notFound();
  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: next ? "monitor.enabled" : "monitor.disabled",
    targetType: "monitor",
    targetId: id,
    targetLabel: updated.name,
  });
  revalidatePath("/monitors");
  redirect(
    withToastRedirect(
      "/monitors",
      next ? "Monitor enabled" : "Monitor disabled",
      next ? "success" : "info",
    ),
  );
}

// ---------- Slice actions for the per-FormCard edit page ----------

const scheduleSchema = z.object({
  intervalSeconds: z.coerce.number().int().min(30).max(3600),
  retryCount: z.coerce.number().int().min(0).max(10).default(0),
  retryDelaySeconds: z.coerce.number().int().min(1).max(300).default(5),
  // Empty string from the form coerces to undefined; 0 is treated as
  // "disabled" by the probes route. Stored as nullable in the DB.
  autoIncidentThreshold: z
    .union([z.literal("").transform(() => null), z.coerce.number().int().min(0).max(50)])
    .optional()
    .nullable(),
});

/**
 * Replaces a monitor's channel subscriptions. The mirror of the monitor picker
 * on the channels page — same join table, addressed from the other side.
 */
export async function updateMonitorChannels(id: string, formData: FormData) {
  const ws = await requireEditor();
  const addr = await monitorSlug(id, ws.workspaceId);

  const [monitor] = await db()
    .select({ id: schema.monitors.id, name: schema.monitors.name })
    .from(schema.monitors)
    .where(monitorScope(id, ws.workspaceId))
    .limit(1);
  if (!monitor) notFound();

  const requested = parseOrFlash(
    uuidList(LIMITS.channelIds),
    formData.getAll("channelIds").map(String).filter(Boolean),
    `/monitors/${addr}/edit`,
  );
  const channels =
    requested.length > 0
      ? await db()
          .select({ id: schema.notificationChannels.id })
          .from(schema.notificationChannels)
          .where(
            and(
              inArray(schema.notificationChannels.id, requested),
              eq(schema.notificationChannels.workspaceId, ws.workspaceId),
            ),
          )
      : [];
  if (channels.length !== requested.length) throw new Error("forbidden");

  await db().transaction(async (tx) => {
    await tx.delete(schema.monitorChannels).where(eq(schema.monitorChannels.monitorId, monitor.id));
    if (channels.length > 0) {
      await tx
        .insert(schema.monitorChannels)
        .values(channels.map((c) => ({ monitorId: id, channelId: c.id })));
    }
  });

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "monitor.updated.channels",
    targetType: "monitor",
    targetId: id,
    targetLabel: monitor.name,
    metadata: { channelIds: channels.map((c) => c.id) },
  });
  revalidatePath("/channels");
  redirect(withToastRedirect(`/monitors/${addr}/edit`, "Notifications saved"));
}

export async function updateMonitorSchedule(id: string, formData: FormData) {
  const ws = await requireEditor();
  const addr = await monitorSlug(id, ws.workspaceId);
  const parsed = parseOrFlash(
    scheduleSchema,
    Object.fromEntries(formData),
    `/monitors/${addr}/edit`,
  );
  const enabled = readEnabled(formData);
  const autoIncidentThreshold =
    parsed.autoIncidentThreshold == null || parsed.autoIncidentThreshold === 0
      ? null
      : parsed.autoIncidentThreshold;
  const [m] = await db()
    .update(schema.monitors)
    .set({
      intervalSeconds: parsed.intervalSeconds,
      retryCount: parsed.retryCount,
      retryDelaySeconds: parsed.retryDelaySeconds,
      autoIncidentThreshold,
      enabled,
      updatedAt: new Date(),
    })
    .where(monitorScope(id, ws.workspaceId))
    .returning({ name: schema.monitors.name });
  if (!m) notFound();
  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "monitor.updated.schedule",
    targetType: "monitor",
    targetId: id,
    targetLabel: m.name,
    metadata: {
      intervalSeconds: parsed.intervalSeconds,
      retryCount: parsed.retryCount,
      retryDelaySeconds: parsed.retryDelaySeconds,
      autoIncidentThreshold,
      enabled,
    },
  });
  revalidatePath(`/monitors/${addr}`);
  redirect(withToastRedirect(`/monitors/${addr}/edit`, "Schedule saved"));
}
