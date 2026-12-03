"use server";

import { and, db, eq, inArray, nextIncidentNumber, schema, sql } from "@openmonitor/db";
import { withToastRedirect } from "@openmonitor/ui";
import { longText, title, uuidList } from "@openmonitor/validators";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { logAudit } from "~/lib/audit";
import { incidentNumber } from "~/lib/resolve-entity";
import { requireEditor } from "~/lib/workspace";
import { parseOrFlash } from "~/lib/zod-flash";

const createIncidentSchema = z.object({
  title: title(),
  severity: z.enum(["minor", "major", "critical"]).default("minor"),
  status: z
    .enum(["investigating", "identified", "monitoring", "resolved"])
    .default("investigating"),
  message: longText(),
  monitorIds: uuidList().default([]),
});

const MAX_UPDATES_PER_INCIDENT = 200;

const updateSchema = z.object({
  status: z.enum(["investigating", "identified", "monitoring", "resolved"]),
  message: longText(),
});

export async function createIncident(formData: FormData) {
  const ws = await requireEditor();
  const monitorIds = formData.getAll("monitorIds").map(String).filter(Boolean);
  const parsed = parseOrFlash(
    createIncidentSchema,
    {
      title: formData.get("title"),
      severity: formData.get("severity"),
      status: formData.get("status"),
      message: formData.get("message"),
      monitorIds,
    },
    // Validation errors bounce to the status-pages list. Creation now lives
    // inside per-page Status Reports tabs (Sheet); the server action doesn't
    // know which page initiated, so we use the workspace status-pages list as
    // a sensible fallback.
    "/status-pages",
  );

  const created = await db().transaction(async (tx) => {
    // Sanity-check: every linked monitor must belong to the current workspace.
    if (parsed.monitorIds.length > 0) {
      const valid = await tx
        .select({ id: schema.monitors.id })
        .from(schema.monitors)
        .where(
          and(
            inArray(schema.monitors.id, parsed.monitorIds),
            eq(schema.monitors.workspaceId, ws.workspaceId),
          ),
        );
      if (valid.length !== parsed.monitorIds.length) {
        throw new Error("forbidden: monitor not in workspace");
      }
    }

    const [incident] = await tx
      .insert(schema.incidents)
      .values({
        workspaceId: ws.workspaceId,
        number: await nextIncidentNumber(tx, ws.workspaceId),
        title: parsed.title,
        severity: parsed.severity,
        status: parsed.status,
        createdBy: ws.userId,
      })
      .returning({ id: schema.incidents.id, number: schema.incidents.number });
    if (!incident) throw new Error("failed to create incident");

    await tx.insert(schema.incidentUpdates).values({
      incidentId: incident.id,
      status: parsed.status,
      message: parsed.message,
      createdBy: ws.userId,
    });

    if (parsed.monitorIds.length > 0) {
      await tx.insert(schema.incidentMonitors).values(
        parsed.monitorIds.map((monitorId) => ({
          incidentId: incident.id,
          monitorId,
        })),
      );
    }

    const monitorNames =
      parsed.monitorIds.length > 0
        ? (
            await tx
              .select({ name: schema.monitors.name })
              .from(schema.monitors)
              .where(inArray(schema.monitors.id, parsed.monitorIds))
          ).map((r) => r.name)
        : [];

    await tx.insert(schema.events).values({
      workspaceId: ws.workspaceId,
      type: "incident.created",
      payload: {
        incident: {
          id: incident.id,
          title: parsed.title,
          status: parsed.status,
          severity: parsed.severity,
        },
        monitorIds: parsed.monitorIds,
        monitorNames,
        message: parsed.message,
      },
    });

    return incident;
  });
  const incidentId = created.id;
  const addr = String(created.number);

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "incident.created",
    targetType: "incident",
    targetId: incidentId,
    targetLabel: parsed.title,
    metadata: { severity: parsed.severity, status: parsed.status },
  });
  revalidatePath("/incidents");
  redirect(withToastRedirect(`/incidents/${addr}`, `Opened “${parsed.title}”`));
}

export async function postIncidentUpdate(incidentId: string, formData: FormData) {
  const ws = await requireEditor();
  const addr = await incidentNumber(incidentId, ws.workspaceId);
  const parsed = parseOrFlash(
    updateSchema,
    {
      status: formData.get("status"),
      message: formData.get("message"),
    },
    `/incidents/${addr}`,
  );

  const incidentTitle = await db().transaction(async (tx) => {
    // Verify the incident lives in the current workspace. Locked so two posts can't both pass the cap.
    const [incident] = await tx
      .select()
      .from(schema.incidents)
      .where(
        and(eq(schema.incidents.id, incidentId), eq(schema.incidents.workspaceId, ws.workspaceId)),
      )
      .limit(1)
      .for("update");
    if (!incident) throw new Error("incident not found in workspace");

    const [posted] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.incidentUpdates)
      .where(eq(schema.incidentUpdates.incidentId, incidentId));
    // The one update still let through closes the incident, so a full one can't be stuck open.
    const closes = parsed.status === "resolved" && incident.status !== "resolved";
    if ((posted?.n ?? 0) >= MAX_UPDATES_PER_INCIDENT && !closes) return null;

    await tx.insert(schema.incidentUpdates).values({
      incidentId,
      status: parsed.status,
      message: parsed.message,
      createdBy: ws.userId,
    });

    const updates: Partial<typeof schema.incidents.$inferInsert> = {
      status: parsed.status,
      updatedAt: new Date(),
    };
    if (parsed.status === "resolved") updates.resolvedAt = new Date();

    await tx
      .update(schema.incidents)
      .set(updates)
      .where(
        and(eq(schema.incidents.id, incidentId), eq(schema.incidents.workspaceId, ws.workspaceId)),
      );

    const linkedMonitors = await tx
      .select({ id: schema.monitors.id, name: schema.monitors.name })
      .from(schema.incidentMonitors)
      .innerJoin(schema.monitors, eq(schema.monitors.id, schema.incidentMonitors.monitorId))
      .where(eq(schema.incidentMonitors.incidentId, incidentId));

    await tx.insert(schema.events).values({
      workspaceId: ws.workspaceId,
      type: parsed.status === "resolved" ? "incident.resolved" : "incident.updated",
      payload: {
        incident: {
          id: incident.id,
          title: incident.title,
          status: parsed.status,
          severity: incident.severity,
        },
        monitorIds: linkedMonitors.map((m) => m.id),
        monitorNames: linkedMonitors.map((m) => m.name),
        message: parsed.message,
      },
    });
    return incident.title;
  });

  if (incidentTitle === null) {
    redirect(
      withToastRedirect(
        `/incidents/${addr}`,
        `This incident has reached ${MAX_UPDATES_PER_INCIDENT} updates. Resolve it and open a new one.`,
        "error",
      ),
    );
  }

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: parsed.status === "resolved" ? "incident.resolved" : "incident.updated",
    targetType: "incident",
    targetId: incidentId,
    targetLabel: incidentTitle,
    metadata: { status: parsed.status },
  });
  revalidatePath(`/incidents/${addr}`);
  revalidatePath("/incidents");
  redirect(
    withToastRedirect(
      `/incidents/${addr}`,
      parsed.status === "resolved" ? "Incident resolved" : "Update posted",
    ),
  );
}
