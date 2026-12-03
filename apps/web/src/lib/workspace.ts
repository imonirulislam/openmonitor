import type { UserRole } from "@openmonitor/db";
import { and, asc, db, eq, isReservedSlug, schema, sql } from "@openmonitor/db";
import { dnsLabelSlug, isUuid } from "@openmonitor/validators";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "~/auth";

const COOKIE_NAME = "openmonitor_workspace_id";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/**
 * A slug being claimed: it becomes a hostname under STATUS_PAGE_ROOT_DOMAIN.
 * Stored slugs that predate the DNS-label rule are not re-validated with this.
 */
export function newWorkspaceSlug() {
  return dnsLabelSlug()
    .refine((slug) => !isReservedSlug(slug), "That address is reserved")
    .refine((slug) => !slug.startsWith("openmonitor"), "That address is reserved");
}

/**
 * A `users` row nobody has signed in to: no password, no SSO identity, no
 * workspace. Only such a row may be given a first password by an invite link
 * or a signup. Table names are literal so it reads the same in SELECT and UPDATE.
 */
export const unclaimedAccount = sql`(
  users.password_hash IS NULL
  AND NOT EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.user_id = users.id)
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.user_id = users.id)
)`;

export type CurrentWorkspace = {
  workspaceId: string;
  role: UserRole;
  userId: string;
  email: string;
};

/**
 * Resolve the current workspace, or null when there is no usable session.
 *
 * Order of preference:
 *   1. The `openmonitor_workspace_id` cookie (set by the workspace switcher),
 *      if the signed-in user is actually a member of that workspace.
 *   2. The `workspaceId` baked into the session at sign-in.
 *
 * The role is re-read from workspace_members either way; the JWT's copy goes
 * stale after a switch or a role change.
 */
export async function getCurrentWorkspaceOrNull(): Promise<CurrentWorkspace | null> {
  const session = await auth();
  if (!session?.user?.id || !session.user.email) return null;
  const identity = { userId: session.user.id, email: session.user.email };

  const cookieStore = await cookies();
  const override = cookieStore.get(COOKIE_NAME)?.value;

  if (override && isUuid(override)) {
    const m = await membership(identity.userId, override);
    if (m) return { workspaceId: override, role: m.role, ...identity };
  }

  if (session.user.workspaceId) {
    const m = await membership(identity.userId, session.user.workspaceId);
    if (m) return { workspaceId: session.user.workspaceId, role: m.role, ...identity };
  }

  // The sign-in workspace was deleted or left; any remaining membership will do.
  const [first] = await db()
    .select({
      workspaceId: schema.workspaceMembers.workspaceId,
      role: schema.workspaceMembers.role,
    })
    .from(schema.workspaceMembers)
    .where(eq(schema.workspaceMembers.userId, identity.userId))
    .orderBy(asc(schema.workspaceMembers.createdAt))
    .limit(1);
  return first ? { ...first, ...identity } : null;
}

async function membership(userId: string, workspaceId: string) {
  const [m] = await db()
    .select({ role: schema.workspaceMembers.role })
    .from(schema.workspaceMembers)
    .where(
      and(
        eq(schema.workspaceMembers.userId, userId),
        eq(schema.workspaceMembers.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  return m ?? null;
}

/** As above, redirecting to /login when there is nothing to resolve. */
export async function getCurrentWorkspace(): Promise<CurrentWorkspace> {
  const ws = await getCurrentWorkspaceOrNull();
  if (!ws) redirect("/login");
  return ws;
}

/**
 * The signed-in user's profile row. Read from the database rather than the
 * JWT, whose `name` is frozen at sign-in and would go stale on rename.
 */
export async function getCurrentUser(): Promise<{
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  lastLoginAt: Date | null;
  createdAt: Date;
}> {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");
  const [user] = await db()
    .select({
      id: schema.users.id,
      email: schema.users.email,
      name: schema.users.name,
      image: schema.users.image,
      lastLoginAt: schema.users.lastLoginAt,
      createdAt: schema.users.createdAt,
    })
    .from(schema.users)
    .where(eq(schema.users.id, session.user.id))
    .limit(1);
  if (!user) redirect("/login");
  return user;
}

/**
 * Editor-or-better in the workspace the user is *looking at*.
 *
 * Every write goes through here rather than reading the session directly: the
 * JWT's workspaceId and role are whatever they were at sign-in, so a switched
 * workspace would write rows into the previous one and be gated on the
 * previous role.
 */
export async function requireEditor(): Promise<CurrentWorkspace> {
  const ws = await getCurrentWorkspace();
  if (ws.role === "viewer") throw new Error("forbidden: editor role required");
  return ws;
}

/** Admin of the current workspace. */
export async function requireAdmin(): Promise<CurrentWorkspace> {
  const ws = await getCurrentWorkspace();
  if (ws.role !== "admin") throw new Error("forbidden: admin role required");
  return ws;
}

/** Convenience wrapper for routes that just need the workspace id. */
export async function getCurrentWorkspaceId(): Promise<string> {
  return (await getCurrentWorkspace()).workspaceId;
}

/** List the workspaces the signed-in user belongs to. */
export async function getUserWorkspaces(): Promise<
  Array<{ id: string; slug: string; name: string; role: UserRole }>
> {
  const session = await auth();
  if (!session?.user?.id) return [];
  return await db()
    .select({
      id: schema.workspaces.id,
      slug: schema.workspaces.slug,
      name: schema.workspaces.name,
      role: schema.workspaceMembers.role,
    })
    .from(schema.workspaceMembers)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.workspaceMembers.workspaceId))
    .where(eq(schema.workspaceMembers.userId, session.user.id));
}

export const WORKSPACE_COOKIE_NAME = COOKIE_NAME;
export const WORKSPACE_COOKIE_MAX_AGE = COOKIE_MAX_AGE;
