"use server";

import { and, db, eq, inArray, schema } from "@openmonitor/db";
import { withToastRedirect } from "@openmonitor/ui";
import { isUuid, LIMITS, name, optionalText, uuid } from "@openmonitor/validators";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { logAudit } from "~/lib/audit";
import { statusPageSlug } from "~/lib/resolve-entity";
import { requireEditor } from "~/lib/workspace";
import { parseOrFlash } from "~/lib/zod-flash";

// ---------- Tree update (the openstatus pattern) ----------
//
// The components page is one big client form. On submit, the entire desired
// state (groups + components) is sent here, and we diff against what's in DB:
//   - Items with a uuid `id` that still exists → UPDATE in place.
//   - Items without an id, or with an id that no longer exists → INSERT.
//   - Existing rows not in the submitted tree → DELETE.
//
// Group ids referenced by components are matched by `clientGroupId` (the
// client's stable handle for both new and existing groups). After groups are
// upserted we map clientGroupId → real db id, then write components.

const componentSchema = z.object({
  // Optional db id; presence (and existence in DB) decides UPDATE vs INSERT.
  id: z.string().max(LIMITS.clientId).optional(),
  type: z.enum(["monitor", "static"]),
  monitorId: uuid.nullable(),
  name: name(),
  description: optionalText(LIMITS.description),
  staticStatus: z.enum(["up", "down", "degraded", "unknown"]).nullable(),
  surface: z.enum(["status", "metrics", "both"]).default("status"),
});

const groupSchema = z.object({
  id: z.string().max(LIMITS.clientId).optional(),
  // Client-assigned stable handle so components can reference their group
  // before it's been written to the DB.
  clientGroupId: z.string().min(1).max(LIMITS.clientId),
  name: name(),
  defaultOpen: z.boolean().default(true),
  components: z.array(componentSchema).max(LIMITS.treeListItems),
});

const treeSchema = z
  .object({
    ungrouped: z.array(componentSchema).max(LIMITS.treeListItems),
    groups: z.array(groupSchema).max(LIMITS.treeGroups),
  })
  .superRefine((tree, ctx) => {
    const total = tree.groups.reduce((n, g) => n + g.components.length, tree.ungrouped.length);
    if (total > LIMITS.treeComponents) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `A page can hold at most ${LIMITS.treeComponents} components`,
      });
    }
  });

export async function updatePageComponentsTree(pageId: string, formData: FormData) {
  const ws = await requireEditor();
  const addr = await statusPageSlug(pageId, ws.workspaceId);

  const raw = formData.get("tree");
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(typeof raw === "string" ? raw : "");
  } catch {
    redirect(
      withToastRedirect(`/status-pages/${addr}/components`, "Invalid form payload", "error"),
    );
  }
  const tree = parseOrFlash(treeSchema, parsedJson, `/status-pages/${addr}/components`);

  await db().transaction(async (tx) => {
    const [page] = await tx
      .select({ id: schema.statusPages.id })
      .from(schema.statusPages)
      .where(
        and(eq(schema.statusPages.id, pageId), eq(schema.statusPages.workspaceId, ws.workspaceId)),
      )
      .limit(1);
    if (!page) notFound();

    const existingComponents = await tx
      .select({
        id: schema.pageComponents.id,
        monitorId: schema.pageComponents.monitorId,
      })
      .from(schema.pageComponents)
      .where(eq(schema.pageComponents.statusPageId, pageId));
    const existingComponentIds = new Set(existingComponents.map((c) => c.id));

    const existingGroups = await tx
      .select({ id: schema.pageComponentGroups.id })
      .from(schema.pageComponentGroups)
      .where(eq(schema.pageComponentGroups.statusPageId, pageId));
    const existingGroupIds = new Set(existingGroups.map((g) => g.id));

    // ---- 1. Compute kept-id sets up front ----
    // Anything in the submitted tree with a real DB id stays; everything
    // else gets deleted in step 2. Doing this BEFORE upserts avoids the
    // unique-(page,monitor) constraint blowing up when a monitor row is
    // removed and re-added in the same submit (an INSERT against an old
    // row not yet deleted would conflict).
    const allTreeComponents = [...tree.ungrouped, ...tree.groups.flatMap((g) => g.components)];
    const keptComponentIds = new Set<string>();
    for (const c of allTreeComponents) {
      if (c.id && isUuid(c.id) && existingComponentIds.has(c.id)) {
        keptComponentIds.add(c.id);
      }
    }

    const newMonitorIds = [
      ...new Set(
        allTreeComponents
          .filter((c) => c.type === "monitor" && !(c.id && keptComponentIds.has(c.id)))
          .map((c) => c.monitorId)
          .filter((id): id is string => id !== null),
      ),
    ];
    if (newMonitorIds.length > 0) {
      const owned = await tx
        .select({ id: schema.monitors.id })
        .from(schema.monitors)
        .where(
          and(
            inArray(schema.monitors.id, newMonitorIds),
            eq(schema.monitors.workspaceId, ws.workspaceId),
          ),
        );
      if (owned.length !== newMonitorIds.length) throw new Error("monitor not in workspace");
    }
    const keptGroupIds = new Set<string>();
    for (const g of tree.groups) {
      if (g.id && isUuid(g.id) && existingGroupIds.has(g.id)) {
        keptGroupIds.add(g.id);
      }
    }

    // ---- 2. Delete first ----
    const componentsToDelete = [...existingComponentIds].filter((id) => !keptComponentIds.has(id));
    if (componentsToDelete.length > 0) {
      await tx
        .delete(schema.pageComponents)
        .where(inArray(schema.pageComponents.id, componentsToDelete));
    }
    const groupsToDelete = [...existingGroupIds].filter((id) => !keptGroupIds.has(id));
    if (groupsToDelete.length > 0) {
      // FK is ON DELETE SET NULL — components inside a deleted group
      // become ungrouped, then we fix their group_id explicitly below.
      await tx
        .delete(schema.pageComponentGroups)
        .where(inArray(schema.pageComponentGroups.id, groupsToDelete));
    }

    // ---- 3. Upsert groups (in submitted order = position 0..N) ----
    const clientGroupIdToDbId = new Map<string, string>();
    for (let i = 0; i < tree.groups.length; i++) {
      const g = tree.groups[i]!;
      const isExisting = g.id && keptGroupIds.has(g.id);
      if (isExisting) {
        await tx
          .update(schema.pageComponentGroups)
          .set({
            name: g.name,
            defaultOpen: g.defaultOpen,
            position: i,
            updatedAt: new Date(),
          })
          .where(eq(schema.pageComponentGroups.id, g.id!));
        clientGroupIdToDbId.set(g.clientGroupId, g.id!);
      } else {
        const [created] = await tx
          .insert(schema.pageComponentGroups)
          .values({
            statusPageId: pageId,
            name: g.name,
            defaultOpen: g.defaultOpen,
            position: i,
          })
          .returning({ id: schema.pageComponentGroups.id });
        if (!created) throw new Error("failed to create group");
        clientGroupIdToDbId.set(g.clientGroupId, created.id);
      }
    }

    // ---- 4. Upsert components (ungrouped first, then per-group) ----
    type Entry = {
      component: z.infer<typeof componentSchema>;
      position: number;
      groupPosition: number;
      groupId: string | null;
    };
    const allEntries: Entry[] = [];
    for (let i = 0; i < tree.ungrouped.length; i++) {
      allEntries.push({
        component: tree.ungrouped[i]!,
        position: i,
        groupPosition: 0,
        groupId: null,
      });
    }
    for (const g of tree.groups) {
      const dbGroupId = clientGroupIdToDbId.get(g.clientGroupId);
      if (!dbGroupId) continue;
      for (let i = 0; i < g.components.length; i++) {
        allEntries.push({
          component: g.components[i]!,
          position: i,
          groupPosition: i,
          groupId: dbGroupId,
        });
      }
    }

    for (const entry of allEntries) {
      const c = entry.component;
      if (c.type === "monitor" && !c.monitorId) {
        throw new Error("monitor component requires monitor_id");
      }
      const isExisting = c.id && keptComponentIds.has(c.id);
      if (isExisting) {
        await tx
          .update(schema.pageComponents)
          .set({
            name: c.name,
            description: c.description,
            staticStatus: c.type === "static" ? (c.staticStatus ?? "up") : null,
            // Only a monitor has response times to publish.
            surface: c.type === "monitor" ? c.surface : "status",
            groupId: entry.groupId,
            position: entry.position,
            groupPosition: entry.groupPosition,
            updatedAt: new Date(),
          })
          .where(eq(schema.pageComponents.id, c.id!));
      } else {
        await tx.insert(schema.pageComponents).values({
          statusPageId: pageId,
          workspaceId: ws.workspaceId,
          type: c.type,
          monitorId: c.type === "monitor" ? c.monitorId : null,
          name: c.name,
          description: c.description,
          staticStatus: c.type === "static" ? (c.staticStatus ?? "up") : null,
          surface: c.type === "monitor" ? c.surface : "status",
          groupId: entry.groupId,
          position: entry.position,
          groupPosition: entry.groupPosition,
        });
      }
    }
  });

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "page_components.updated",
    targetType: "user",
    targetId: pageId,
    metadata: {
      ungrouped: tree.ungrouped.length,
      groups: tree.groups.length,
    },
  });

  revalidatePath(`/status-pages/${addr}/components`);
  redirect(withToastRedirect(`/status-pages/${addr}/components`, "Components saved"));
}
