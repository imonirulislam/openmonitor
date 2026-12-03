import { and, type db, eq, inArray, ne, schema, sql } from "@openmonitor/db";

type Conn = ReturnType<typeof db>;

/**
 * Ids of the monitors a status page shows: monitors of its components that are
 * enabled and not metrics-only. Incidents and maintenances are public on a page
 * only through one of these, so every public surface must scope with this one
 * definition or the feed and the page disagree about what is visible.
 */
export async function pageMonitorIds(
  conn: Conn,
  page: { id: string; workspaceId: string },
): Promise<string[]> {
  const rows = await conn
    .select({ id: schema.monitors.id })
    .from(schema.pageComponents)
    .innerJoin(schema.monitors, eq(schema.monitors.id, schema.pageComponents.monitorId))
    .where(
      and(
        eq(schema.pageComponents.statusPageId, page.id),
        eq(schema.pageComponents.workspaceId, page.workspaceId),
        eq(schema.monitors.workspaceId, page.workspaceId),
        eq(schema.monitors.enabled, true),
        ne(schema.pageComponents.surface, "metrics"),
      ),
    );
  return [...new Set(rows.map((r) => r.id))];
}

/** Incidents linked to any of `monitorIds`. One with no linked monitor is on no page. */
export function incidentIdsFor(conn: Conn, monitorIds: string[]) {
  return conn
    .select({ id: schema.incidentMonitors.incidentId })
    .from(schema.incidentMonitors)
    .where(
      // An empty inArray is not something to rely on; say false outright.
      monitorIds.length > 0 ? inArray(schema.incidentMonitors.monitorId, monitorIds) : sql`false`,
    );
}

export function maintenanceIdsFor(conn: Conn, monitorIds: string[]) {
  return conn
    .select({ id: schema.maintenanceMonitors.maintenanceId })
    .from(schema.maintenanceMonitors)
    .where(
      monitorIds.length > 0
        ? inArray(schema.maintenanceMonitors.monitorId, monitorIds)
        : sql`false`,
    );
}
