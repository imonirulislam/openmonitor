"use server";

import { and, db, eq, schema } from "@openmonitor/db";
import { withToastRedirect } from "@openmonitor/ui";
import { isUuid, longText, name, title } from "@openmonitor/validators";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { logAudit } from "~/lib/audit";
import { requireEditor } from "~/lib/workspace";
import { parseOrFlash } from "~/lib/zod-flash";

const writeSchema = z.object({
  name: name(),
  titleTemplate: title(),
  messageTemplate: longText(),
});

function templateScope(id: string, workspaceId: string) {
  return and(
    eq(schema.incidentTemplates.id, id),
    eq(schema.incidentTemplates.workspaceId, workspaceId),
  );
}

export async function createIncidentTemplate(formData: FormData) {
  const ws = await requireEditor();
  const parsed = parseOrFlash(writeSchema, Object.fromEntries(formData), "/settings/templates");

  await db().insert(schema.incidentTemplates).values({
    workspaceId: ws.workspaceId,
    name: parsed.name,
    titleTemplate: parsed.titleTemplate,
    messageTemplate: parsed.messageTemplate,
    createdBy: ws.userId,
  });

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "incident_template.created",
    targetType: "incident",
    targetId: null,
    targetLabel: parsed.name,
  });

  revalidatePath("/settings/templates");
  redirect(withToastRedirect("/settings/templates", `Created “${parsed.name}”`));
}

export async function updateIncidentTemplate(id: string, formData: FormData) {
  const ws = await requireEditor();
  if (!isUuid(id)) notFound();
  const parsed = parseOrFlash(writeSchema, Object.fromEntries(formData), "/settings/templates");

  const [updated] = await db()
    .update(schema.incidentTemplates)
    .set({
      name: parsed.name,
      titleTemplate: parsed.titleTemplate,
      messageTemplate: parsed.messageTemplate,
      updatedAt: new Date(),
    })
    .where(templateScope(id, ws.workspaceId))
    .returning({ id: schema.incidentTemplates.id });
  if (!updated) notFound();

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "incident_template.updated",
    targetType: "incident",
    targetId: null,
    targetLabel: parsed.name,
  });

  revalidatePath("/settings/templates");
  redirect(withToastRedirect("/settings/templates", "Template saved"));
}

export async function deleteIncidentTemplate(id: string) {
  const ws = await requireEditor();
  if (!isUuid(id)) notFound();
  const [deleted] = await db()
    .delete(schema.incidentTemplates)
    .where(templateScope(id, ws.workspaceId))
    .returning({ name: schema.incidentTemplates.name });
  if (!deleted) notFound();
  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "incident_template.deleted",
    targetType: "incident",
    targetId: null,
    targetLabel: deleted.name,
  });
  revalidatePath("/settings/templates");
  redirect(withToastRedirect("/settings/templates", "Template deleted", "info"));
}
