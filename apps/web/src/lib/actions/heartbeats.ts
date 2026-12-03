"use server";

import { randomBytes } from "node:crypto";
import { and, db, eq, schema } from "@openmonitor/db";
import { withToastRedirect } from "@openmonitor/ui";
import { isUuid, LIMITS, legacySlug, name, optionalText } from "@openmonitor/validators";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { logAudit } from "~/lib/audit";
import { heartbeatSlug } from "~/lib/resolve-entity";
import { requireEditor } from "~/lib/workspace";
import { parseOrFlash } from "~/lib/zod-flash";

const writeSchema = z.object({
  slug: legacySlug({ min: 2 }),
  name: name(),
  description: optionalText(LIMITS.description),
  expectedIntervalSeconds: z.coerce.number().int().min(30).max(86_400).default(300),
  graceSeconds: z.coerce.number().int().min(0).max(3_600).default(60),
});

function scope(id: string, workspaceId: string) {
  return and(
    eq(schema.heartbeatMonitors.id, id),
    eq(schema.heartbeatMonitors.workspaceId, workspaceId),
  );
}

/** 20 random bytes hex-encoded — opaque to anyone who didn't create it. */
function generateToken(): string {
  return randomBytes(20).toString("hex");
}

export async function createHeartbeat(formData: FormData) {
  const ws = await requireEditor();
  const parsed = parseOrFlash(writeSchema, Object.fromEntries(formData), "/heartbeats");

  const enabled = formData.get("enabled") === "true";
  const [created] = await db()
    .insert(schema.heartbeatMonitors)
    .values({
      workspaceId: ws.workspaceId,
      slug: parsed.slug,
      name: parsed.name,
      description: parsed.description,
      expectedIntervalSeconds: parsed.expectedIntervalSeconds,
      graceSeconds: parsed.graceSeconds,
      token: generateToken(),
      enabled,
    })
    .returning({ id: schema.heartbeatMonitors.id });

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "heartbeat.created",
    targetType: "monitor",
    targetId: created?.id,
    targetLabel: parsed.name,
  });

  revalidatePath("/heartbeats");
  redirect(withToastRedirect(`/heartbeats/${created?.id}`, `Created “${parsed.name}”`));
}

export async function updateHeartbeat(id: string, formData: FormData) {
  const ws = await requireEditor();
  const addr = await heartbeatSlug(id, ws.workspaceId);
  const parsed = parseOrFlash(writeSchema, Object.fromEntries(formData), `/heartbeats/${addr}`);
  const enabled = formData.get("enabled") === "true";

  const [updated] = await db()
    .update(schema.heartbeatMonitors)
    .set({
      slug: parsed.slug,
      name: parsed.name,
      description: parsed.description,
      expectedIntervalSeconds: parsed.expectedIntervalSeconds,
      graceSeconds: parsed.graceSeconds,
      enabled,
      updatedAt: new Date(),
    })
    .where(scope(id, ws.workspaceId))
    .returning({ id: schema.heartbeatMonitors.id });
  if (!updated) notFound();

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "heartbeat.updated",
    targetType: "monitor",
    targetId: id,
    targetLabel: parsed.name,
  });

  revalidatePath(`/heartbeats/${addr}`);
  redirect(withToastRedirect("/heartbeats", "Heartbeat saved"));
}

/** Mint a new token, invalidating the old one. */
export async function rotateHeartbeatToken(id: string) {
  const ws = await requireEditor();
  const addr = await heartbeatSlug(id, ws.workspaceId);
  const [rotated] = await db()
    .update(schema.heartbeatMonitors)
    .set({ token: generateToken(), updatedAt: new Date() })
    .where(scope(id, ws.workspaceId))
    .returning({ name: schema.heartbeatMonitors.name });
  if (!rotated) notFound();
  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "heartbeat.token_rotated",
    targetType: "monitor",
    targetId: id,
    targetLabel: rotated.name,
  });
  revalidatePath(`/heartbeats/${addr}`);
  redirect(withToastRedirect(`/heartbeats/${addr}`, "Token rotated", "info"));
}

export async function deleteHeartbeat(id: string) {
  const ws = await requireEditor();
  if (!isUuid(id)) notFound();
  const [deleted] = await db()
    .delete(schema.heartbeatMonitors)
    .where(scope(id, ws.workspaceId))
    .returning({ name: schema.heartbeatMonitors.name });
  if (!deleted) notFound();
  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "heartbeat.deleted",
    targetType: "monitor",
    targetId: id,
    targetLabel: deleted.name,
  });
  revalidatePath("/heartbeats");
  redirect(withToastRedirect("/heartbeats", "Heartbeat deleted", "info"));
}
