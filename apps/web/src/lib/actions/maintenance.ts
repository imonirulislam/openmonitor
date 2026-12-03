"use server";

import { and, db, eq, inArray, schema } from "@openmonitor/db";
import { withToastRedirect } from "@openmonitor/ui";
import {
  dateRange,
  isUuid,
  LIMITS,
  optionalText,
  recurrenceRule,
  title,
  uuidList,
} from "@openmonitor/validators";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { requireEditor } from "~/lib/workspace";
import { parseOrFlash } from "~/lib/zod-flash";

// The public status API expands the rule on every request and rrule walks from
// startsAt, so the rule shape and the past bound are what keep that walk short.
const maintenanceSchema = z
  .object({
    title: title(),
    description: optionalText(LIMITS.longText),
    startsAt: z.string().datetime(),
    endsAt: z.string().datetime(),
    monitorIds: uuidList().default([]),
    recurrenceRule: recurrenceRule().optional(),
    recurrenceUntil: z.string().datetime().optional(),
  })
  .superRefine(dateRange({ maxPastDays: 365, maxFutureDays: 730 }));

export async function createMaintenance(formData: FormData) {
  const ws = await requireEditor();
  const monitorIds = formData.getAll("monitorIds").map(String).filter(Boolean);
  const rrule = (formData.get("recurrenceRule") as string | null)?.trim();
  const ruleUntil = (formData.get("recurrenceUntil") as string | null)?.trim();
  const parsed = parseOrFlash(
    maintenanceSchema,
    {
      title: formData.get("title"),
      description: formData.get("description"),
      startsAt: formData.get("startsAt"),
      endsAt: formData.get("endsAt"),
      monitorIds,
      recurrenceRule: rrule ? rrule : undefined,
      recurrenceUntil: ruleUntil ? ruleUntil : undefined,
    },
    "/maintenance",
  );

  await db().transaction(async (tx) => {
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

    const [m] = await tx
      .insert(schema.maintenances)
      .values({
        workspaceId: ws.workspaceId,
        title: parsed.title,
        description: parsed.description,
        startsAt: new Date(parsed.startsAt),
        endsAt: new Date(parsed.endsAt),
        recurrenceRule: parsed.recurrenceRule ?? null,
        recurrenceUntil: parsed.recurrenceUntil ? new Date(parsed.recurrenceUntil) : null,
        createdBy: ws.userId,
      })
      .returning({ id: schema.maintenances.id });
    if (!m) throw new Error("failed to create maintenance");

    if (parsed.monitorIds.length > 0) {
      await tx.insert(schema.maintenanceMonitors).values(
        parsed.monitorIds.map((monitorId) => ({
          maintenanceId: m.id,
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
      type: "maintenance.scheduled",
      payload: {
        maintenance: {
          id: m.id,
          title: parsed.title,
          description: parsed.description,
        },
        monitorIds: parsed.monitorIds,
        monitorNames,
        startsAt: parsed.startsAt,
        endsAt: parsed.endsAt,
      },
    });
  });

  revalidatePath("/maintenance");
  redirect(withToastRedirect("/maintenance", `Scheduled “${parsed.title}”`));
}

/** Cancel an upcoming or in-progress maintenance window. */
export async function cancelMaintenance(id: string) {
  const ws = await requireEditor();
  if (!isUuid(id)) notFound();
  await db()
    .update(schema.maintenances)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(
      and(eq(schema.maintenances.id, id), eq(schema.maintenances.workspaceId, ws.workspaceId)),
    );
  revalidatePath("/maintenance");
  redirect(withToastRedirect("/maintenance", "Maintenance cancelled", "info"));
}

export async function deleteMaintenance(id: string) {
  const ws = await requireEditor();
  if (!isUuid(id)) notFound();
  await db()
    .delete(schema.maintenances)
    .where(
      and(eq(schema.maintenances.id, id), eq(schema.maintenances.workspaceId, ws.workspaceId)),
    );
  revalidatePath("/maintenance");
  redirect(withToastRedirect("/maintenance", "Maintenance deleted", "info"));
}
