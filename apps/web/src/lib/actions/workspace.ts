"use server";

import { and, db, eq, schema } from "@openmonitor/db";
import { withToastRedirect } from "@openmonitor/ui";
import { isUuid, legacySlug, name } from "@openmonitor/validators";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { logAudit } from "~/lib/audit";
import { isOperator } from "~/lib/operator";
import { isUniqueViolation } from "~/lib/pg-errors";
import { signupsEnabled } from "~/lib/signups";
import { getCurrentUser, newWorkspaceSlug, requireAdmin, workspaceCookie } from "~/lib/workspace";
import { parseOrFlash } from "~/lib/zod-flash";

const renameSchema = z.object({
  name: name(),
  // Checked against newWorkspaceSlug() in the action, and only when it changed.
  slug: legacySlug({ min: 2 }),
});

const createSchema = z.object({
  name: name(),
  slug: newWorkspaceSlug(),
});

const CREATE_PATH = "/settings/workspace?new=1";
const SLUG_TAKEN = "That address is already taken";
const MAX_WORKSPACES_PER_USER = 10;

class WorkspaceCapReached extends Error {}

async function setWorkspaceCookie(workspaceId: string) {
  const { name: cookieName, options } = workspaceCookie();
  (await cookies()).set(cookieName, workspaceId, options);
}

/**
 * Set the cookie that overrides which workspace the user is currently acting
 * in. Called by the sidebar workspace switcher. Verifies membership before
 * setting so a hand-poked cookie can't grant access.
 */
export async function switchWorkspace(workspaceId: string): Promise<void> {
  const user = await getCurrentUser();
  if (!isUuid(workspaceId)) throw new Error("forbidden: not a member of that workspace");

  const [m] = await db()
    .select({ workspaceId: schema.workspaceMembers.workspaceId })
    .from(schema.workspaceMembers)
    .where(
      and(
        eq(schema.workspaceMembers.userId, user.id),
        eq(schema.workspaceMembers.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!m) throw new Error("forbidden: not a member of that workspace");

  await setWorkspaceCookie(workspaceId);

  // Reload the dashboard so server components re-render with the new workspace.
  redirect("/");
}

/**
 * A new workspace is a new tenant, so it follows the signup switch: closed
 * signups leave it to the operator. Everyone else is capped per account.
 */
export async function createWorkspace(formData: FormData) {
  const user = await getCurrentUser();
  const operator = isOperator(user.email);
  if (!signupsEnabled() && !operator) {
    redirect(
      withToastRedirect(
        "/settings/workspace",
        "New workspaces are created by the instance operator",
        "error",
      ),
    );
  }
  const parsed = parseOrFlash(createSchema, Object.fromEntries(formData), CREATE_PATH);

  let workspaceId: string;
  try {
    workspaceId = await db().transaction(async (tx) => {
      // The user row is the lock: two concurrent creates would both pass the count.
      await tx
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.id, user.id))
        .for("update");
      const memberships = await tx
        .select({ workspaceId: schema.workspaceMembers.workspaceId })
        .from(schema.workspaceMembers)
        .where(eq(schema.workspaceMembers.userId, user.id));
      if (!operator && memberships.length >= MAX_WORKSPACES_PER_USER) {
        throw new WorkspaceCapReached();
      }

      const [w] = await tx
        .insert(schema.workspaces)
        .values({ name: parsed.name, slug: parsed.slug })
        .returning({ id: schema.workspaces.id });
      if (!w) throw new Error("failed to create workspace");
      await tx.insert(schema.workspaceMembers).values({
        workspaceId: w.id,
        userId: user.id,
        role: "admin",
      });
      return w.id;
    });
  } catch (err) {
    if (err instanceof WorkspaceCapReached) {
      redirect(
        withToastRedirect(
          "/settings/workspace",
          `You can belong to at most ${MAX_WORKSPACES_PER_USER} workspaces`,
          "error",
        ),
      );
    }
    if (isUniqueViolation(err)) redirect(withToastRedirect(CREATE_PATH, SLUG_TAKEN, "error"));
    throw err;
  }

  await logAudit({
    workspaceId,
    actor: { id: user.id, email: user.email },
    action: "workspace.created",
    targetType: "user", // bit of a stretch — workspace targetType isn't enumerated
    targetId: workspaceId,
    targetLabel: parsed.name,
    metadata: { slug: parsed.slug },
  });

  await setWorkspaceCookie(workspaceId);

  revalidatePath("/");
  redirect(withToastRedirect("/", `Created workspace “${parsed.name}”`));
}

export async function renameWorkspace(formData: FormData) {
  const ws = await requireAdmin();
  const parsed = parseOrFlash(renameSchema, Object.fromEntries(formData), "/settings/workspace");

  const [current] = await db()
    .select({ slug: schema.workspaces.slug })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, ws.workspaceId))
    .limit(1);
  if (!current) throw new Error("workspace not found");
  if (parsed.slug !== current.slug) {
    parseOrFlash(newWorkspaceSlug(), parsed.slug, "/settings/workspace");
  }

  try {
    await db()
      .update(schema.workspaces)
      .set({ name: parsed.name, slug: parsed.slug, updatedAt: new Date() })
      .where(eq(schema.workspaces.id, ws.workspaceId));
  } catch (err) {
    if (isUniqueViolation(err)) {
      redirect(withToastRedirect("/settings/workspace", SLUG_TAKEN, "error"));
    }
    throw err;
  }

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "workspace.updated",
    targetType: "user",
    targetId: ws.workspaceId,
    targetLabel: parsed.name,
    metadata: { slug: parsed.slug },
  });

  revalidatePath("/settings/workspace");
  redirect(withToastRedirect("/settings/workspace", "Workspace updated"));
}

export async function deleteWorkspace(): Promise<void> {
  const ws = await requireAdmin();

  // Refuse to delete the very last workspace someone is in. They'd lose access
  // to everything; we'd rather make them create another one first.
  const memberships = await db()
    .select({ id: schema.workspaceMembers.workspaceId })
    .from(schema.workspaceMembers)
    .where(eq(schema.workspaceMembers.userId, ws.userId));
  if (memberships.length <= 1) {
    throw new Error("cannot delete your only workspace");
  }

  // No audit row: audit_logs cascade with the workspace they belong to.
  await db().delete(schema.workspaces).where(eq(schema.workspaces.id, ws.workspaceId));

  // Clear the override cookie so the user falls back to one of their others.
  const { name: cookieName, options } = workspaceCookie();
  (await cookies()).delete({ name: cookieName, path: options.path, secure: options.secure });

  redirect(withToastRedirect("/", "Workspace deleted", "info"));
}
