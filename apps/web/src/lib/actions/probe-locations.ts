"use server";

import {
  and,
  db,
  eq,
  generateProbeToken,
  hashProbeToken,
  inArray,
  isNull,
  or,
  schema,
} from "@openmonitor/db";
import { withToastRedirect } from "@openmonitor/ui";
import { isUuid, LIMITS, name, uuidList } from "@openmonitor/validators";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { logAudit } from "~/lib/audit";
import { isOperator } from "~/lib/operator";
import { requireAdmin, requireEditor } from "~/lib/workspace";

export type ProbeTokenState =
  | { ok: true; secret: string; id: string; rotated: boolean }
  | { ok: false; error: string }
  | null;

const PATH = "/settings/probe-locations";

/** Shared locations plus this workspace's own private ones. */
const visibleTo = (workspaceId: string) =>
  or(isNull(schema.probeLocations.workspaceId), eq(schema.probeLocations.workspaceId, workspaceId));

const locationSchema = z.object({
  name: name(LIMITS.probeLocationName),
  // Stored on every probe result and used as the reduction key, so keep it to
  // the shape people expect in a region column.
  region: z
    .string()
    .trim()
    .min(1)
    .max(LIMITS.region)
    .regex(/^[a-z0-9-]+$/, "lowercase letters, numbers and dashes only"),
  // Optional. @openmonitor/regions infers one from the code, which is wrong
  // for a self-hosted box reusing an IATA name; this overrides it.
  provider: z.string().trim().max(LIMITS.provider).optional(),
});

/**
 * Loads a location the caller is allowed to change, and decides who that is.
 *
 * The two kinds of location have different owners, so one role check can't
 * cover both. A shared row (workspaceId null) is the deployment's own fleet:
 * rotating its token breaks probing for every tenant using that region until
 * their checkers are redeployed, so it takes an instance operator. A private
 * row belongs to one workspace and its admin owns it outright.
 *
 * `admin` alone is not sufficient for the shared case — it comes from
 * workspace_members, so anyone who creates a workspace is an admin of it.
 *
 * Audit rows for these land in the operator's current workspace, so a tenant
 * relying on a shared location can't see it change from their own log.
 */
async function requireMutableLocation(id: string) {
  const ws = await requireEditor();
  if (!isUuid(id)) throw new Error("probe location not found");

  const [location] = await db()
    .select({
      id: schema.probeLocations.id,
      region: schema.probeLocations.region,
      workspaceId: schema.probeLocations.workspaceId,
    })
    .from(schema.probeLocations)
    .where(and(eq(schema.probeLocations.id, id), visibleTo(ws.workspaceId)))
    .limit(1);
  if (!location) throw new Error("probe location not found");

  if (location.workspaceId === null) {
    if (!isOperator(ws.email)) {
      throw new Error("forbidden: shared probe locations are managed by the instance operator");
    }
  } else if (ws.role !== "admin") {
    throw new Error("forbidden");
  }

  return { ws, location };
}

/**
 * Returns the token exactly once, as action state. Only the hash is stored, so
 * there is no way to show it again — losing it means rotating.
 */
export async function createProbeLocation(
  _prev: ProbeTokenState,
  formData: FormData,
): Promise<ProbeTokenState> {
  const ws = await requireAdmin();
  const result = locationSchema.safeParse(Object.fromEntries(formData));
  if (!result.success) {
    return { ok: false, error: result.error.issues[0]?.message ?? "Validation failed" };
  }
  const parsed = result.data;

  // Default to a private location owned by the caller's workspace. Only an
  // instance operator can add to the shared fleet, because every other tenant
  // then gets to select it.
  const wantsShared = formData.get("shared") === "on";
  if (wantsShared && !isOperator(ws.email)) {
    return { ok: false, error: "Only the instance operator can create shared locations" };
  }

  const token = generateProbeToken();
  const [created] = await db()
    .insert(schema.probeLocations)
    .values({
      workspaceId: wantsShared ? null : ws.workspaceId,
      name: parsed.name,
      region: parsed.region,
      provider: parsed.provider ? parsed.provider : null,
      tokenHash: hashProbeToken(token),
    })
    .returning({ id: schema.probeLocations.id });
  if (!created) return { ok: false, error: "Could not create the location" };

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "probe_location.created",
    targetType: "probe_location",
    targetId: created.id,
    targetLabel: parsed.region,
    metadata: { shared: wantsShared },
  });
  revalidatePath(PATH);
  return { ok: true, secret: token, id: created.id, rotated: false };
}

/** Invalidates the old token immediately; any checker still using it gets 401. */
export async function rotateProbeLocationToken(
  _prev: ProbeTokenState,
  id: string,
): Promise<ProbeTokenState> {
  const { ws, location } = await requireMutableLocation(id);
  const token = generateProbeToken();

  const [updated] = await db()
    .update(schema.probeLocations)
    .set({ tokenHash: hashProbeToken(token), updatedAt: new Date() })
    .where(eq(schema.probeLocations.id, id))
    .returning({ id: schema.probeLocations.id });
  if (!updated) return { ok: false, error: "Probe location not found" };

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "probe_location.token_rotated",
    targetType: "probe_location",
    targetId: id,
    targetLabel: location.region,
  });
  revalidatePath(PATH);
  return { ok: true, secret: token, id: updated.id, rotated: true };
}

export async function setProbeLocationEnabled(id: string, enabled: boolean) {
  const { ws, location } = await requireMutableLocation(id);
  await db()
    .update(schema.probeLocations)
    .set({ enabled: z.boolean().parse(enabled), updatedAt: new Date() })
    .where(eq(schema.probeLocations.id, id));
  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: enabled ? "probe_location.enabled" : "probe_location.disabled",
    targetType: "probe_location",
    targetId: id,
    targetLabel: location.region,
  });
  revalidatePath(PATH);
  redirect(withToastRedirect(PATH, enabled ? "Location enabled" : "Location disabled", "info"));
}

/**
 * Also clears this region's rows in monitor_region_status, so the derived
 * status stops counting a region that will never report again.
 */
export async function deleteProbeLocation(id: string) {
  const { ws, location } = await requireMutableLocation(id);

  await db().transaction(async (tx) => {
    // Which monitors this location covered, read before the delete — cascading
    // the location away takes its assignment rows with it.
    const covered = await tx
      .select({ monitorId: schema.probeLocationMonitors.monitorId })
      .from(schema.probeLocationMonitors)
      .where(eq(schema.probeLocationMonitors.probeLocationId, id));
    const coveredIds = covered.map((c) => c.monitorId);

    await tx.delete(schema.probeLocations).where(eq(schema.probeLocations.id, id));
    if (coveredIds.length === 0) return;

    // monitor_region_status is keyed by region string, not by location id, so
    // cascade doesn't reach it. Left behind, the stale row keeps voting in the
    // reduction forever.
    //
    // Scoping this to the caller's workspace would be wrong for a shared
    // location, whose monitors span tenants — everyone else would keep a stale
    // row. Scope to the monitors this location actually covered instead, minus
    // any that another location still probes under the same region name, since
    // those names aren't unique: a workspace's private "eu-west" has to survive
    // the shared "eu-west" being removed.
    const stillCovered = await tx
      .select({ monitorId: schema.probeLocationMonitors.monitorId })
      .from(schema.probeLocationMonitors)
      .innerJoin(
        schema.probeLocations,
        eq(schema.probeLocations.id, schema.probeLocationMonitors.probeLocationId),
      )
      .where(
        and(
          eq(schema.probeLocations.region, location.region),
          inArray(schema.probeLocationMonitors.monitorId, coveredIds),
        ),
      );

    const keep = new Set(stillCovered.map((s) => s.monitorId));
    const orphaned = coveredIds.filter((m) => !keep.has(m));
    if (orphaned.length === 0) return;

    await tx
      .delete(schema.monitorRegionStatus)
      .where(
        and(
          eq(schema.monitorRegionStatus.region, location.region),
          inArray(schema.monitorRegionStatus.monitorId, orphaned),
        ),
      );
  });

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "probe_location.deleted",
    targetType: "probe_location",
    targetId: id,
    targetLabel: location.region,
  });
  revalidatePath(PATH);
  redirect(withToastRedirect(PATH, "Location deleted", "info"));
}

/**
 * Replaces this workspace's assignments for a location, in one transaction.
 *
 * "This workspace's" is load-bearing. A shared location carries assignments
 * from every tenant that selected it, so clearing the whole set and re-inserting
 * the caller's would silently stop probing everyone else's monitors from that
 * region — no error, no audit trail, just results that quietly stop arriving.
 * Both the delete and the insert are therefore scoped to monitors the caller
 * owns, which also means an editor never needs rights over the location itself.
 */
export async function setProbeLocationMonitors(id: string, monitorIds: string[]) {
  const ws = await requireEditor();
  if (!isUuid(id)) throw new Error("probe location not found");
  const requested = uuidList().parse(monitorIds);

  const [location] = await db()
    .select({ id: schema.probeLocations.id, region: schema.probeLocations.region })
    .from(schema.probeLocations)
    .where(and(eq(schema.probeLocations.id, id), visibleTo(ws.workspaceId)))
    .limit(1);
  if (!location) throw new Error("probe location not found");

  // Only monitors in this workspace, so a poisoned form can't assign across
  // tenants.
  const owned = await db()
    .select({ id: schema.monitors.id })
    .from(schema.monitors)
    .where(eq(schema.monitors.workspaceId, ws.workspaceId));
  const ownedIds = new Set(owned.map((m) => m.id));
  const toAssign = requested.filter((m) => ownedIds.has(m));

  await db().transaction(async (tx) => {
    await tx
      .delete(schema.probeLocationMonitors)
      .where(
        and(
          eq(schema.probeLocationMonitors.probeLocationId, id),
          inArray(
            schema.probeLocationMonitors.monitorId,
            tx
              .select({ id: schema.monitors.id })
              .from(schema.monitors)
              .where(eq(schema.monitors.workspaceId, ws.workspaceId)),
          ),
        ),
      );
    if (toAssign.length > 0) {
      await tx
        .insert(schema.probeLocationMonitors)
        .values(toAssign.map((monitorId) => ({ probeLocationId: id, monitorId })));
    }
  });

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "probe_location.monitors_updated",
    targetType: "probe_location",
    targetId: id,
    targetLabel: location.region,
    metadata: { assigned: toAssign.length },
  });
  revalidatePath(PATH);
  redirect(withToastRedirect(PATH, `Assigned ${toAssign.length} monitor(s)`));
}
