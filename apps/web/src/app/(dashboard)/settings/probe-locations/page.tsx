import { asc, db, eq, isNull, or, schema } from "@openmonitor/db";
import { SectionDescription, SectionHeader, SectionTitle } from "@openmonitor/ui";
import {
  type MonitorOption,
  type ProbeLocationRow,
  ProbeLocationsTable,
} from "~/components/probe-locations-table";
import { isOperator } from "~/lib/operator";
import { getCurrentWorkspace } from "~/lib/workspace";
import { CreateProbeLocationForm } from "./create-form";

export default async function ProbeLocationsPage() {
  const ws = await getCurrentWorkspace();

  const locations = await db()
    .select({
      id: schema.probeLocations.id,
      name: schema.probeLocations.name,
      region: schema.probeLocations.region,
      provider: schema.probeLocations.provider,
      enabled: schema.probeLocations.enabled,
      lastSeenAt: schema.probeLocations.lastSeenAt,
      workspaceId: schema.probeLocations.workspaceId,
    })
    .from(schema.probeLocations)
    // Shared locations are the operator's fleet, visible to every workspace.
    .where(
      or(
        isNull(schema.probeLocations.workspaceId),
        eq(schema.probeLocations.workspaceId, ws.workspaceId),
      ),
    )
    .orderBy(asc(schema.probeLocations.region));

  const monitors: MonitorOption[] = await db()
    .select({
      id: schema.monitors.id,
      name: schema.monitors.name,
      slug: schema.monitors.slug,
    })
    .from(schema.monitors)
    .where(eq(schema.monitors.workspaceId, ws.workspaceId))
    .orderBy(asc(schema.monitors.slug));

  // Scoped to this workspace's monitors. A shared location carries assignments
  // from every tenant that selected it, and an unfiltered read would ship their
  // monitor ids to this page and show the wrong boxes ticked.
  const assignments = await db()
    .select({
      probeLocationId: schema.probeLocationMonitors.probeLocationId,
      monitorId: schema.probeLocationMonitors.monitorId,
    })
    .from(schema.probeLocationMonitors)
    .innerJoin(schema.monitors, eq(schema.monitors.id, schema.probeLocationMonitors.monitorId))
    .where(eq(schema.monitors.workspaceId, ws.workspaceId));

  const byLocation = new Map<string, string[]>();
  for (const a of assignments) {
    const list = byLocation.get(a.probeLocationId) ?? [];
    list.push(a.monitorId);
    byLocation.set(a.probeLocationId, list);
  }

  // Shared locations belong to the deployment, not to any workspace, so only an
  // instance operator may change one. The server actions enforce this; mirroring
  // it here keeps the UI from offering buttons that would only throw.
  const operator = isOperator(ws.email);

  const rows: ProbeLocationRow[] = locations.map((l) => ({
    id: l.id,
    name: l.name,
    region: l.region,
    provider: l.provider,
    enabled: l.enabled,
    lastSeenAt: l.lastSeenAt,
    shared: l.workspaceId === null,
    canManage: l.workspaceId === null ? operator : ws.role === "admin",
    monitorIds: byLocation.get(l.id) ?? [],
  }));

  return (
    <div className="flex flex-col gap-6">
      <SectionHeader>
        <SectionTitle>Probe locations</SectionTitle>
        <SectionDescription>
          Each location runs a checker and reports results under its own region. The token
          identifies the location, so a checker can't report as a region it isn't. Shared locations
          belong to this deployment and can be selected by any workspace; monitors choose their
          regions on the monitor form.
        </SectionDescription>
      </SectionHeader>

      <ProbeLocationsTable locations={rows} monitors={monitors} />

      {ws.role === "admin" ? <CreateProbeLocationForm operator={operator} /> : null}
    </div>
  );
}
