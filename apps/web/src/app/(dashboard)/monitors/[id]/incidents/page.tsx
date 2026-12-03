import { and, db, desc, eq, schema } from "@openmonitor/db";
import { notFound } from "next/navigation";
import { IncidentsTable } from "~/components/incidents-table";
import { monitorIdFrom } from "~/lib/resolve-entity";
import { getCurrentWorkspaceId } from "~/lib/workspace";

export default async function MonitorIncidentsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: idOrSlug } = await params;
  const workspaceId = await getCurrentWorkspaceId();
  const id = await monitorIdFrom(idOrSlug, workspaceId);
  const conn = db();
  const [monitor] = await conn
    .select({ id: schema.monitors.id })
    .from(schema.monitors)
    .where(and(eq(schema.monitors.id, id), eq(schema.monitors.workspaceId, workspaceId)))
    .limit(1);
  if (!monitor) notFound();

  const rows = await conn
    .select({
      id: schema.incidents.id,
      number: schema.incidents.number,
      title: schema.incidents.title,
      status: schema.incidents.status,
      severity: schema.incidents.severity,
      startedAt: schema.incidents.startedAt,
      resolvedAt: schema.incidents.resolvedAt,
    })
    .from(schema.incidents)
    .innerJoin(schema.incidentMonitors, eq(schema.incidentMonitors.incidentId, schema.incidents.id))
    .where(eq(schema.incidentMonitors.monitorId, id))
    .orderBy(desc(schema.incidents.startedAt));

  return (
    <IncidentsTable
      rows={rows.map((i) => ({
        id: i.id,
        number: i.number,
        title: i.title,
        status: i.status,
        severity: i.severity,
        startedAt: i.startedAt.toISOString(),
        resolvedAt: i.resolvedAt?.toISOString() ?? null,
      }))}
    />
  );
}
