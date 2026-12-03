import { normalizeRecurrenceRule } from "@openmonitor/validators";
import { type Context, Hono } from "hono";
// rrule's main entry is a UMD bundle; named ESM imports fail at runtime.
// Default-import then destructure to get the actual exports.
import rrulePkg from "rrule";

const { rrulestr } = rrulePkg as unknown as typeof import("rrule");

import {
  type DayBucket,
  dailyBucketsMany,
  type LatencyPercentileBucket,
  latencyBuckets,
  latencyPercentilesMany,
} from "@openmonitor/clickhouse";
import { and, asc, db, desc, eq, gte, inArray, schema, sql } from "@openmonitor/db";
import { incidentIdsFor, maintenanceIdsFor, pageMonitorIds } from "../lib/page-scope";
import { type PublicScopeQuery, publicQuery, requestedPage, slugParam } from "../lib/public-query";
import { gatePage, resolveStatusPage } from "../lib/resolve-page";

export const statusRoutes = new Hono();

// rrule walks from dtstart, so even a cheap rule costs one step per period since then.
const MAX_RECURRENCE_AGE_MS = 10 * 365 * 24 * 60 * 60 * 1000;

const MAX_INCIDENTS = 50;
const MAX_UPDATES_PER_INCIDENT = 20;

function recentUpdates(conn: ReturnType<typeof db>, incidentIds: string[]) {
  const rankedUpdates = conn
    .select({
      incidentId: schema.incidentUpdates.incidentId,
      status: schema.incidentUpdates.status,
      message: schema.incidentUpdates.message,
      createdAt: schema.incidentUpdates.createdAt,
      fromLatest:
        sql<number>`row_number() over (partition by ${schema.incidentUpdates.incidentId} order by ${schema.incidentUpdates.createdAt} desc, ${schema.incidentUpdates.id} desc)`.as(
          "from_latest",
        ),
      fromFirst:
        sql<number>`row_number() over (partition by ${schema.incidentUpdates.incidentId} order by ${schema.incidentUpdates.createdAt} asc, ${schema.incidentUpdates.id} asc)`.as(
          "from_first",
        ),
      total:
        sql<number>`(count(*) over (partition by ${schema.incidentUpdates.incidentId}))::int`.as(
          "total",
        ),
    })
    .from(schema.incidentUpdates)
    .where(inArray(schema.incidentUpdates.incidentId, incidentIds))
    .as("ranked_updates");
  return conn
    .select()
    .from(rankedUpdates)
    .where(
      sql`${rankedUpdates.fromLatest} <= ${MAX_UPDATES_PER_INCIDENT} or ${rankedUpdates.fromFirst} = 1`,
    )
    .orderBy(asc(rankedUpdates.createdAt), desc(rankedUpdates.fromLatest));
}

statusRoutes.get("/v1/status", publicQuery, async (c) => {
  const q = c.req.valid("query");
  const conn = db();
  const recentSince = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  // Resolve which status page this request targets. Three ways to specify:
  //   1. ?workspace=<slug>&page=<slug> — explicit pair
  //   2. ?statusPage=<slug>            — page slug across workspaces (back-compat)
  //   3. (nothing)                     — default workspace's default page
  // The status-page app forwards the original request Host as ?host=. A host
  // that names a page decides it; slugs sent with it have to agree.
  const page = await resolveStatusPage(conn, q.workspace, requestedPage(q), q.host);
  const denied = gatePage(c, page);
  if (denied || !page) return denied ?? c.json({ error: "status page not found" }, 404);
  const ws = page.workspaceId;

  // Components visible on this status page. LEFT JOIN so type='static' rows
  // (monitor_id IS NULL) flow through. Name + description come from the
  // page_components row (admin overrides), not the underlying monitor. Status
  // is monitor.currentStatus for monitor-typed components, or the admin-set
  // staticStatus for static ones.
  const componentRows = await conn
    .select({
      id: schema.pageComponents.id,
      type: schema.pageComponents.type,
      surface: schema.pageComponents.surface,
      monitorId: schema.pageComponents.monitorId,
      monitorSlug: schema.monitors.slug,
      monitorEnabled: schema.monitors.enabled,
      name: schema.pageComponents.name,
      description: schema.pageComponents.description,
      monitorStatus: schema.monitors.currentStatus,
      staticStatus: schema.pageComponents.staticStatus,
      lastCheckedAt: schema.monitors.lastCheckedAt,
      groupId: schema.pageComponents.groupId,
      position: schema.pageComponents.position,
      groupPosition: schema.pageComponents.groupPosition,
    })
    .from(schema.pageComponents)
    .leftJoin(schema.monitors, eq(schema.monitors.id, schema.pageComponents.monitorId))
    .where(
      and(
        eq(schema.pageComponents.statusPageId, page.id),
        eq(schema.pageComponents.workspaceId, ws),
      ),
    )
    .orderBy(asc(schema.pageComponents.position), asc(schema.pageComponents.groupPosition));

  // Hide monitor-typed components whose underlying monitor has been disabled.
  // Static components always surface.
  const enabledComponents = componentRows.filter(
    (c) => c.type === "static" || c.monitorEnabled === true,
  );
  // The uptime list, and the only set the page's overall status is computed
  // from. A metrics-only component is a dependency we show without claiming
  // its outage as ours.
  const visibleComponents = enabledComponents.filter((c) => c.surface !== "metrics");
  const metricComponents = enabledComponents.filter(
    (c) => c.surface !== "status" && c.type === "monitor" && c.monitorSlug,
  );

  const componentGroupRows = await conn
    .select({
      id: schema.pageComponentGroups.id,
      name: schema.pageComponentGroups.name,
      defaultOpen: schema.pageComponentGroups.defaultOpen,
    })
    .from(schema.pageComponentGroups)
    .where(eq(schema.pageComponentGroups.statusPageId, page.id))
    .orderBy(asc(schema.pageComponentGroups.position));

  // Page-scope filter: only surface incidents/maintenances linked to monitors
  // that actually live on this status page. Otherwise a workspace incident
  // affecting monitor X would leak onto every page in the workspace, even
  // pages that don't include X.
  const scopeMonitorIds = await pageMonitorIds(conn, page);
  const pageIncidentIdsSubquery = incidentIdsFor(conn, scopeMonitorIds);

  // Active (non-resolved) incidents — workspace + page-scoped.
  const activeIncidents = await conn
    .select()
    .from(schema.incidents)
    .where(
      and(
        eq(schema.incidents.workspaceId, ws),
        sql`${schema.incidents.status} <> 'resolved'`,
        inArray(schema.incidents.id, pageIncidentIdsSubquery),
      ),
    )
    .orderBy(desc(schema.incidents.startedAt))
    .limit(MAX_INCIDENTS);

  // Past resolved incidents — last 30 days, for the events feed. Same scope.
  const pastIncidents = await conn
    .select()
    .from(schema.incidents)
    .where(
      and(
        eq(schema.incidents.workspaceId, ws),
        eq(schema.incidents.status, "resolved"),
        gte(schema.incidents.startedAt, recentSince),
        inArray(schema.incidents.id, pageIncidentIdsSubquery),
      ),
    )
    .orderBy(desc(schema.incidents.startedAt))
    .limit(MAX_INCIDENTS);

  const allIncidents = [...activeIncidents, ...pastIncidents];
  const incidentIds = allIncidents.map((i) => i.id);

  // The opening update plus the most recent ones; a long incident is cut in the middle.
  const allUpdates = incidentIds.length > 0 ? await recentUpdates(conn, incidentIds) : [];

  const updatesByIncident = new Map<
    string,
    Array<{ status: string; message: string; createdAt: string }>
  >();
  const updateCountByIncident = new Map<string, number>();
  for (const u of allUpdates) {
    const list = updatesByIncident.get(u.incidentId) ?? [];
    list.push({
      status: u.status,
      message: u.message,
      createdAt: u.createdAt.toISOString(),
    });
    updatesByIncident.set(u.incidentId, list);
    updateCountByIncident.set(u.incidentId, u.total);
  }

  // `affected` names only monitors this page shows, under the name the page gives them.
  const affectedByMonitorId = new Map<string, { slug: string; name: string }>();
  for (const c of visibleComponents) {
    if (c.type !== "monitor" || !c.monitorId || !c.monitorSlug) continue;
    if (!affectedByMonitorId.has(c.monitorId)) {
      affectedByMonitorId.set(c.monitorId, { slug: c.monitorSlug, name: c.name });
    }
  }
  const affectedMonitorIds = scopeMonitorIds.filter((id) => affectedByMonitorId.has(id));

  const incidentMonitorRows =
    incidentIds.length > 0 && affectedMonitorIds.length > 0
      ? await conn
          .select({
            incidentId: schema.incidentMonitors.incidentId,
            monitorId: schema.incidentMonitors.monitorId,
          })
          .from(schema.incidentMonitors)
          .where(
            and(
              inArray(schema.incidentMonitors.incidentId, incidentIds),
              inArray(schema.incidentMonitors.monitorId, affectedMonitorIds),
            ),
          )
      : [];

  const monitorsByIncident = new Map<string, Array<{ slug: string; name: string }>>();
  for (const r of incidentMonitorRows) {
    const monitor = affectedByMonitorId.get(r.monitorId);
    if (!monitor) continue;
    const list = monitorsByIncident.get(r.incidentId) ?? [];
    list.push(monitor);
    monitorsByIncident.set(r.incidentId, list);
  }

  const buildIncident = (i: (typeof activeIncidents)[number]) => {
    const updates = updatesByIncident.get(i.id) ?? [];
    return {
      id: i.id,
      title: i.title,
      status: i.status,
      severity: i.severity,
      startedAt: i.startedAt.toISOString(),
      resolvedAt: i.resolvedAt?.toISOString() ?? null,
      affected: monitorsByIncident.get(i.id) ?? [],
      updates,
      updateCount: updateCountByIncident.get(i.id) ?? updates.length,
      latestUpdate: updates[updates.length - 1]?.message ?? null,
    };
  };

  const pageMaintenanceIdsSubquery = maintenanceIdsFor(conn, scopeMonitorIds);

  // Active + scheduled/in-progress maintenance for banner; past completed for feed.
  // Recurrence: rows with a recurrenceRule are kept regardless of endsAt because
  // future occurrences may still be valid; we expand them below.
  const upcomingMaintenance = await conn
    .select()
    .from(schema.maintenances)
    .where(
      and(
        eq(schema.maintenances.workspaceId, ws),
        sql`${schema.maintenances.status} <> 'completed'`,
        sql`${schema.maintenances.status} <> 'cancelled'`,
        sql`(${schema.maintenances.endsAt} >= now() OR ${schema.maintenances.recurrenceRule} IS NOT NULL)`,
        inArray(schema.maintenances.id, pageMaintenanceIdsSubquery),
      ),
    )
    .orderBy(asc(schema.maintenances.startsAt));

  const pastMaintenance = await conn
    .select()
    .from(schema.maintenances)
    .where(
      and(
        eq(schema.maintenances.workspaceId, ws),
        eq(schema.maintenances.status, "completed"),
        gte(schema.maintenances.endsAt, recentSince),
        inArray(schema.maintenances.id, pageMaintenanceIdsSubquery),
      ),
    )
    .orderBy(desc(schema.maintenances.endsAt));

  const maintenanceIds = [...upcomingMaintenance, ...pastMaintenance].map((m) => m.id);
  const maintenanceMonitorRows =
    maintenanceIds.length > 0 && affectedMonitorIds.length > 0
      ? await conn
          .select({
            maintenanceId: schema.maintenanceMonitors.maintenanceId,
            monitorId: schema.maintenanceMonitors.monitorId,
          })
          .from(schema.maintenanceMonitors)
          .where(
            and(
              inArray(schema.maintenanceMonitors.maintenanceId, maintenanceIds),
              inArray(schema.maintenanceMonitors.monitorId, affectedMonitorIds),
            ),
          )
      : [];

  const monitorsByMaintenance = new Map<string, Array<{ slug: string; name: string }>>();
  for (const r of maintenanceMonitorRows) {
    const monitor = affectedByMonitorId.get(r.monitorId);
    if (!monitor) continue;
    const list = monitorsByMaintenance.get(r.maintenanceId) ?? [];
    list.push(monitor);
    monitorsByMaintenance.set(r.maintenanceId, list);
  }

  // Expand recurring maintenance into projected occurrences. We surface the
  // original row plus up to MAX_PROJECTED future starts within a 90-day
  // horizon (or recurrenceUntil if sooner). Each projected instance keeps the
  // base id with a `#<iso>` suffix so the client can dedupe.
  const HORIZON_MS = 90 * 24 * 60 * 60 * 1000;
  const MAX_PROJECTED = 12;

  type ExpandedMaintenance = (typeof upcomingMaintenance)[number] & { occurrenceId: string };
  const expanded: ExpandedMaintenance[] = [];
  const now = Date.now();
  const horizonDate = new Date(now + HORIZON_MS);

  for (const m of upcomingMaintenance) {
    if (m.endsAt.getTime() >= now) {
      expanded.push({ ...m, occurrenceId: m.id });
    }
    if (!m.recurrenceRule) continue;
    // Rows written before the rule was validated: only the cheap allowlisted
    // shape reaches rrule, in the validator's canonical spelling.
    const safeRule = normalizeRecurrenceRule(m.recurrenceRule);
    if (!safeRule || now - m.startsAt.getTime() > MAX_RECURRENCE_AGE_MS) continue;
    try {
      const rule = rrulestr(safeRule, { dtstart: m.startsAt });
      const cap = m.recurrenceUntil
        ? new Date(Math.min(horizonDate.getTime(), m.recurrenceUntil.getTime()))
        : horizonDate;
      if (cap.getTime() < now) continue;
      const occurrences = rule.between(new Date(now), cap, true, (_d, i) => i < MAX_PROJECTED);
      const durationMs = m.endsAt.getTime() - m.startsAt.getTime();
      for (const start of occurrences) {
        if (start.getTime() <= m.startsAt.getTime()) continue;
        expanded.push({
          ...m,
          startsAt: start,
          endsAt: new Date(start.getTime() + durationMs),
          occurrenceId: `${m.id}#${start.toISOString()}`,
        });
      }
    } catch {
      // Bad RRULE — log nothing here, just skip projection. The base row
      // still surfaces if it's currently active.
    }
  }
  expanded.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());

  const buildMaintenance = (m: ExpandedMaintenance) => ({
    id: m.occurrenceId,
    title: m.title,
    description: m.description,
    status: m.status,
    startsAt: m.startsAt.toISOString(),
    endsAt: m.endsAt.toISOString(),
    affected: monitorsByMaintenance.get(m.id) ?? [],
  });

  return c.json({
    page: {
      name: page.name,
      logoUrl: page.logoUrl,
      iconUrl: page.iconUrl,
      primaryColor: page.primaryColor,
      customCss: page.customCss,
      homepageUrl: page.homepageUrl,
      contactUrl: page.contactUrl,
      showAttribution: page.showAttribution,
      protected: page.passwordHash !== null,
    },
    components: visibleComponents.map((c) => ({
      id: c.id,
      type: c.type,
      monitorSlug: c.monitorSlug,
      name: c.name,
      description: c.description,
      status: c.type === "monitor" ? (c.monitorStatus ?? "unknown") : (c.staticStatus ?? "unknown"),
      lastCheckedAt: c.lastCheckedAt?.toISOString() ?? null,
      groupId: c.groupId,
    })),
    metricMonitors: metricComponents.map((c) => ({
      id: c.id,
      monitorSlug: c.monitorSlug,
      name: c.name,
      description: c.description,
    })),
    componentGroups: componentGroupRows.map((g) => ({
      id: g.id,
      name: g.name,
      defaultOpen: g.defaultOpen,
    })),
    incidents: activeIncidents.map(buildIncident),
    maintenances: expanded.map(buildMaintenance),
    pastIncidents: pastIncidents.map(buildIncident),
    pastMaintenances: pastMaintenance.map((m) => buildMaintenance({ ...m, occurrenceId: m.id })),
  });
});

type HistoryMonitor = { id: string; slug: string; name: string };

type DayEvent = {
  type: "incident" | "maintenance";
  id: string;
  title: string;
  status: string;
  severity?: "minor" | "major" | "critical";
  autoCreated?: boolean;
  /** ISO timestamp marking the event's start. */
  from: string;
  /** ISO timestamp marking the event's end. Null for ongoing events. */
  to: string | null;
};

/**
 * Shared preamble for the history endpoints: window, timezone, page lookup and
 * the unlock check. Returns a response instead of a context when access fails.
 */
async function historyRequest(c: Context, q: PublicScopeQuery) {
  const conn = db();
  const page = await resolveStatusPage(conn, q.workspace, requestedPage(q), q.host);
  const denied = gatePage(c, page);
  if (denied || !page) {
    return { denied: denied ?? c.json({ error: "status page not found" }, 404) } as const;
  }
  return { conn, page, days: q.days, tz: q.tz } as const;
}

/**
 * Monitors on `page` matching `slugs`. Joining through `page_components` is
 * what keeps a probed-but-not-public monitor out of the response.
 */
async function monitorsOnPage(
  conn: ReturnType<typeof db>,
  page: { id: string; workspaceId: string },
  slugs: string[],
): Promise<HistoryMonitor[]> {
  if (slugs.length === 0) return [];
  return conn
    .select({
      id: schema.monitors.id,
      slug: schema.monitors.slug,
      name: schema.monitors.name,
    })
    .from(schema.monitors)
    .innerJoin(schema.pageComponents, eq(schema.pageComponents.monitorId, schema.monitors.id))
    .where(
      and(
        inArray(schema.monitors.slug, slugs),
        eq(schema.monitors.workspaceId, page.workspaceId),
        eq(schema.pageComponents.statusPageId, page.id),
      ),
    );
}

/**
 * Day buckets plus the incidents and maintenances overlapping them, for any
 * number of monitors in three queries rather than three per monitor.
 */
async function buildHistories(
  conn: ReturnType<typeof db>,
  workspaceId: string,
  monitors: HistoryMonitor[],
  days: number,
  tz: string,
) {
  if (monitors.length === 0) return [];
  const monitorIds = monitors.map((m) => m.id);

  // Bucketing in SQL avoids JS Date manipulation in arbitrary timezones (which
  // Node does poorly without an extra library). Applying the timezone at read
  // time is also why there's no rollup table: a pre-aggregated day would have
  // to pick one, and every page configured for another would render days of 23
  // or 25 hours on its tracker.
  const bucketRows = await dailyBucketsMany(monitorIds, days, tz);
  const bucketsByMonitor = new Map<string, DayBucket[]>();
  for (const row of bucketRows) {
    const { monitorId, ...day } = row;
    const list = bucketsByMonitor.get(monitorId);
    if (list) list.push(day);
    else bucketsByMonitor.set(monitorId, [day]);
  }

  // Per-day membership is computed in JS — at most ~180 days against typically
  // <50 events, so the cross-product is cheap and the SQL stays simple.
  // Recurring maintenances are kept as their base window (RRULE expansion
  // happens elsewhere); single occurrences cover the common case.
  const windowStartIso = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const incidentRows = await conn
    .select({
      monitorId: schema.incidentMonitors.monitorId,
      id: schema.incidents.id,
      title: schema.incidents.title,
      status: schema.incidents.status,
      severity: schema.incidents.severity,
      startedAt: schema.incidents.startedAt,
      resolvedAt: schema.incidents.resolvedAt,
      autoCreated: schema.incidents.autoCreated,
    })
    .from(schema.incidents)
    .innerJoin(schema.incidentMonitors, eq(schema.incidentMonitors.incidentId, schema.incidents.id))
    .where(
      and(
        eq(schema.incidents.workspaceId, workspaceId),
        inArray(schema.incidentMonitors.monitorId, monitorIds),
        // Parenthesise the OR — without these, AND binds tighter and the
        // workspace/monitor filters end up only applying to the IS NULL
        // branch, leaking incidents from other monitors that happen to be
        // within the window.
        sql`(${schema.incidents.resolvedAt} IS NULL OR ${schema.incidents.resolvedAt} >= ${windowStartIso})`,
      ),
    );
  const maintenanceRows = await conn
    .select({
      monitorId: schema.maintenanceMonitors.monitorId,
      id: schema.maintenances.id,
      title: schema.maintenances.title,
      status: schema.maintenances.status,
      startsAt: schema.maintenances.startsAt,
      endsAt: schema.maintenances.endsAt,
    })
    .from(schema.maintenances)
    .innerJoin(
      schema.maintenanceMonitors,
      eq(schema.maintenanceMonitors.maintenanceId, schema.maintenances.id),
    )
    .where(
      and(
        eq(schema.maintenances.workspaceId, workspaceId),
        inArray(schema.maintenanceMonitors.monitorId, monitorIds),
        sql`${schema.maintenances.endsAt} >= ${windowStartIso}`,
      ),
    );

  const eventsByMonitor = new Map<string, DayEvent[]>();
  function addEvent(monitorId: string, event: DayEvent) {
    const list = eventsByMonitor.get(monitorId);
    if (list) list.push(event);
    else eventsByMonitor.set(monitorId, [event]);
  }
  for (const r of incidentRows) {
    addEvent(r.monitorId, {
      type: "incident",
      id: r.id,
      title: r.title,
      status: r.status,
      severity: r.severity,
      autoCreated: r.autoCreated,
      from: r.startedAt.toISOString(),
      to: r.resolvedAt?.toISOString() ?? null,
    });
  }
  for (const r of maintenanceRows) {
    addEvent(r.monitorId, {
      type: "maintenance",
      id: r.id,
      title: r.title,
      status: r.status,
      from: r.startsAt.toISOString(),
      to: r.endsAt.toISOString(),
    });
  }

  const now = Date.now();
  return monitors.map((monitor) => {
    const events = eventsByMonitor.get(monitor.id) ?? [];
    /**
     * An event overlaps a day if its `from` is on or before the day's UTC
     * end and its `to` (or now, for ongoing) is on or after the day's UTC
     * start. We use UTC day boundaries here for simplicity — the day cell's
     * `date` string is already in `tz`, and a 24h span is a stable enough
     * proxy for the small visual difference between TZs the UI shows.
     */
    function eventsForDay(date: string): DayEvent[] {
      const start = new Date(`${date}T00:00:00Z`).getTime();
      const end = start + 24 * 60 * 60 * 1000;
      return events.filter((e) => {
        const f = new Date(e.from).getTime();
        const t = e.to ? new Date(e.to).getTime() : now;
        return f < end && t >= start;
      });
    }

    const out = (bucketsByMonitor.get(monitor.id) ?? []).map((r) => {
      const failed = r.degraded + r.down;
      const dayEvents = eventsForDay(r.date);
      if (r.total === 0) {
        return { ...r, failed, events: dayEvents, status: "no_data" as const };
      }
      // Day-level rollup uses a hybrid rule: a day is `down` only when there
      // are at least 2 failures AND less than 95% success. Otherwise:
      //   - 0 failures → up
      //   - 1 failure (any ratio) → degraded
      //   - 2+ failures with ratio ≥ 95% → degraded
      // This avoids labelling a partial day as "Outage" off a single failure
      // (e.g. 1/4 failed → 75% — that's the early-morning case the public
      // tracker used to flip red after one bad probe). `unknown` rows count
      // toward total but neither ok nor failed, so a day full of unknowns
      // still drags the ratio low.
      const ratio = r.ok / r.total;
      const status =
        failed === 0
          ? ("up" as const)
          : failed >= 2 && ratio < 0.95
            ? ("down" as const)
            : ("degraded" as const);
      return { ...r, failed, events: dayEvents, status };
    });

    return {
      monitor: { id: monitor.id, slug: monitor.slug, name: monitor.name },
      days: out,
      tz,
    };
  });
}

// Registered before the `:slug` routes so a monitor slugged "history" can't
// shadow it.
statusRoutes.get("/v1/monitors/history", publicQuery, async (c) => {
  const q = c.req.valid("query");
  const ctx = await historyRequest(c, q);
  if ("denied" in ctx) return ctx.denied;
  const { conn, page, days, tz } = ctx;
  const slugs = q.slugs;

  const monitors = await monitorsOnPage(conn, page, slugs);
  // Preserve the caller's order so it can zip the response against its list.
  const bySlug = new Map(monitors.map((m) => [m.slug, m]));
  const ordered = slugs.map((s) => bySlug.get(s)).filter((m) => m !== undefined);

  return c.json({ monitors: await buildHistories(conn, page.workspaceId, ordered, days, tz), tz });
});

statusRoutes.get("/v1/monitors/:slug/history", publicQuery, async (c) => {
  const slug = slugParam.safeParse(c.req.param("slug"));
  if (!slug.success) return c.json({ error: "monitor not found" }, 404);
  const ctx = await historyRequest(c, c.req.valid("query"));
  if ("denied" in ctx) return ctx.denied;
  const { conn, page, days, tz } = ctx;

  const [monitor] = await monitorsOnPage(conn, page, [slug.data]);
  if (!monitor) return c.json({ error: "monitor not found" }, 404);

  const [history] = await buildHistories(conn, page.workspaceId, [monitor], days, tz);
  return c.json(history);
});

// Registered before the `:slug` routes, same as the history batch.
statusRoutes.get("/v1/monitors/latency", publicQuery, async (c) => {
  const q = c.req.valid("query");
  const ctx = await historyRequest(c, q);
  if ("denied" in ctx) return ctx.denied;
  const { conn, page } = ctx;
  const { hours, slugs } = q;
  const monitors = await monitorsOnPage(conn, page, slugs);
  const bySlug = new Map(monitors.map((m) => [m.slug, m]));
  const ordered = slugs.map((s) => bySlug.get(s)).filter((m) => m !== undefined);
  if (ordered.length === 0) return c.json({ hours, monitors: [] });

  const buckets = await latencyPercentilesMany(
    ordered.map((m) => m.id),
    hours,
  );
  const byMonitor = new Map<string, LatencyPercentileBucket[]>();
  for (const row of buckets) {
    const list = byMonitor.get(row.monitorId);
    if (list) list.push(row);
    else byMonitor.set(row.monitorId, [row]);
  }

  return c.json({
    hours,
    monitors: ordered.map((m) => ({
      monitor: { id: m.id, slug: m.slug, name: m.name },
      buckets: (byMonitor.get(m.id) ?? []).map(({ monitorId: _id, ...b }) => b),
    })),
  });
});

statusRoutes.get("/v1/monitors/:slug/latency", publicQuery, async (c) => {
  const parsedSlug = slugParam.safeParse(c.req.param("slug"));
  if (!parsedSlug.success) return c.json({ error: "monitor not found" }, 404);
  const slug = parsedSlug.data;
  const q = c.req.valid("query");
  // Default 24h window, configurable up to 7 days. ~10-minute buckets are
  // hard-coded — they match the admin chart and keep the response payload
  // small enough to render server-side without pagination.
  const ctx = await historyRequest(c, q);
  if ("denied" in ctx) return ctx.denied;
  const { conn, page } = ctx;
  const { hours } = q;

  const [monitor] = await conn
    .select({
      id: schema.monitors.id,
      slug: schema.monitors.slug,
      name: schema.monitors.name,
    })
    .from(schema.monitors)
    .innerJoin(schema.pageComponents, eq(schema.pageComponents.monitorId, schema.monitors.id))
    .where(
      and(
        eq(schema.monitors.slug, slug),
        eq(schema.monitors.workspaceId, page.workspaceId),
        eq(schema.pageComponents.statusPageId, page.id),
      ),
    )
    .limit(1);

  if (!monitor) return c.json({ error: "monitor not found" }, 404);

  // p95 is the one aggregate a rollup couldn't serve — percentiles aren't
  // additive — so this reads raw rows. ClickHouse computes it natively.
  const result = await latencyBuckets(monitor.id, hours);

  return c.json({
    monitor: { id: monitor.id, slug: monitor.slug, name: monitor.name },
    hours,
    buckets: result,
  });
});
