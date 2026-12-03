"use server";

import { createHash, randomBytes } from "node:crypto";
import { hashPassword, verifyPassword } from "@openmonitor/auth/password";
import { and, db, eq, hitRateLimit, inArray, schema, sql } from "@openmonitor/db";
import { withToastRedirect } from "@openmonitor/ui";
import { email, inviteToken, isUuid, LIMITS, name, password, uuid } from "@openmonitor/validators";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { auth } from "~/auth";
import { logAudit } from "~/lib/audit";
import { clientIp } from "~/lib/client-ip";
import { isOperator } from "~/lib/operator";
import { getCurrentWorkspace, requireAdmin, unclaimedAccount } from "~/lib/workspace";
import { parseOrFlash } from "~/lib/zod-flash";

const MEMBERS_PATH = "/settings/members";
const ACCOUNT_PATH = "/settings/account";
const ROLES = ["admin", "editor", "viewer"] as const;
type Role = (typeof ROLES)[number];
const roleSchema = z.enum(ROLES);
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// ---------- Account self-service ----------

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(LIMITS.passwordMax),
    newPassword: password(),
    confirmPassword: z.string().max(LIMITS.passwordMax),
  })
  .refine((d) => d.newPassword === d.confirmPassword, {
    message: "passwords don't match",
    path: ["confirmPassword"],
  });

const profileSchema = z.object({ name: name() });

export async function updateOwnProfile(formData: FormData) {
  const ws = await getCurrentWorkspace();
  const parsed = parseOrFlash(profileSchema, Object.fromEntries(formData), ACCOUNT_PATH);

  await db()
    .update(schema.users)
    .set({ name: parsed.name, updatedAt: new Date() })
    .where(eq(schema.users.id, ws.userId));

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "user.profile_updated",
    targetType: "user",
    targetId: ws.userId,
    targetLabel: ws.email,
  });

  revalidatePath(ACCOUNT_PATH);
  redirect(withToastRedirect(ACCOUNT_PATH, "Profile updated"));
}

export async function changeOwnPassword(formData: FormData) {
  const ws = await getCurrentWorkspace();
  const parsed = parseOrFlash(changePasswordSchema, Object.fromEntries(formData), ACCOUNT_PATH);

  const limit = await hitRateLimit(`password-change:${ws.userId}`, 10, 15 * 60);
  if (!limit.allowed) {
    redirect(withToastRedirect(ACCOUNT_PATH, "Too many attempts. Try again later.", "error"));
  }

  const [user] = await db()
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, ws.userId))
    .limit(1);
  if (!user || !user.passwordHash) throw new Error("password not set on this account");

  const ok = await verifyPassword(user.passwordHash, parsed.currentPassword);
  if (!ok) {
    redirect(withToastRedirect(ACCOUNT_PATH, "Current password is incorrect", "error"));
  }

  const newHash = await hashPassword(parsed.newPassword);
  await db()
    .update(schema.users)
    .set({ passwordHash: newHash, updatedAt: new Date() })
    .where(eq(schema.users.id, ws.userId));

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "user.password_changed",
    targetType: "user",
    targetId: ws.userId,
    targetLabel: ws.email,
  });

  redirect(withToastRedirect(ACCOUNT_PATH, "Password updated"));
}

// ---------- Member management (admin only) ----------

const inviteSchema = z.object({
  email: email(),
  name: z.string().trim().max(LIMITS.name).optional(),
  role: roleSchema,
});

const changeRoleSchema = z.object({ userId: uuid, role: roleSchema });

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function generateToken(): string {
  return randomBytes(32).toString("hex");
}

/**
 * verification_tokens identifiers, `<kind>:<workspace>:<user>:<role>`.
 *
 * `invite` carries the SHA-256 of a link token and is the only kind that can
 * set a password, so it is only ever written for an unclaimed account (see
 * `unclaimedAccount`). `join` is a pending membership for an account somebody
 * already owns: its owner accepts while signed in and no link exists.
 */
function identifiersFor(workspaceId: string, userId: string): string[] {
  return (["invite", "join"] as const).flatMap((kind) =>
    ROLES.map((role) => `${kind}:${workspaceId}:${userId}:${role}`),
  );
}

function parseIdentifier(
  identifier: string,
  kind: "invite" | "join",
): { workspaceId: string; userId: string; role: Role } | null {
  const parts = identifier.split(":");
  if (parts.length !== 4) return null;
  const [tag, workspaceId, userId, role] = parts;
  if (tag !== kind || !isUuid(workspaceId) || !isUuid(userId)) return null;
  const parsedRole = roleSchema.safeParse(role);
  return parsedRole.success ? { workspaceId, userId, role: parsedRole.data } : null;
}

type InviteOutcome =
  | { kind: "refused" }
  | { kind: "member" }
  | { kind: "added"; userId: string }
  | { kind: "pending"; userId: string }
  | { kind: "link"; userId: string; token: string };

/**
 * Invites an email into the current workspace. Nothing is granted here: the
 * membership row is written when the invite is accepted, from the invite's own
 * workspace and role.
 *
 * A link that sets a password exists only for an unclaimed account. For an
 * account somebody owns there is no link at all, or the inviter could consume
 * it and take the account over; that person accepts from their own session.
 *
 * The one direct grant: an owned account with no workspace at all cannot sign
 * in to accept anything, so it is added outright. It has no other tenant's data
 * to expose.
 */
export async function inviteMember(formData: FormData) {
  const ws = await requireAdmin();
  const parsed = parseOrFlash(inviteSchema, Object.fromEntries(formData), MEMBERS_PATH);

  const limit = await hitRateLimit(`invite:${ws.userId}`, 50, 60 * 60);
  if (!limit.allowed) {
    redirect(withToastRedirect(MEMBERS_PATH, "Too many invites. Try again later.", "error"));
  }

  const outcome = await db().transaction(async (tx): Promise<InviteOutcome> => {
    const [existing] = await tx
      .select({
        id: schema.users.id,
        unclaimed: sql<boolean>`${unclaimedAccount}`,
        hasWorkspace: sql<boolean>`EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.user_id = users.id)`,
      })
      .from(schema.users)
      .where(eq(schema.users.email, parsed.email))
      .limit(1);
    const owned = !!existing && !existing.unclaimed;

    // Operator accounts come from the bootstrap script only. A link for one
    // would let the inviter set the operator's password.
    if (!owned && isOperator(parsed.email)) return { kind: "refused" };

    let userId = existing?.id;
    if (existing) {
      const [member] = await tx
        .select({ userId: schema.workspaceMembers.userId })
        .from(schema.workspaceMembers)
        .where(
          and(
            eq(schema.workspaceMembers.workspaceId, ws.workspaceId),
            eq(schema.workspaceMembers.userId, existing.id),
          ),
        )
        .limit(1);
      if (member) return { kind: "member" };
    } else {
      const [created] = await tx
        .insert(schema.users)
        .values({
          email: parsed.email,
          name: parsed.name || null,
          role: "viewer",
          isActive: false,
        })
        .returning({ id: schema.users.id });
      if (!created) throw new Error("failed to create user");
      userId = created.id;
    }
    if (!userId) throw new Error("failed to create user");

    await tx
      .delete(schema.verificationTokens)
      .where(inArray(schema.verificationTokens.identifier, identifiersFor(ws.workspaceId, userId)));

    if (existing && owned && !existing.hasWorkspace) {
      await tx
        .insert(schema.workspaceMembers)
        .values({ workspaceId: ws.workspaceId, userId, role: parsed.role })
        .onConflictDoNothing();
      return { kind: "added", userId };
    }

    const expires = new Date(Date.now() + INVITE_TTL_MS);
    const token = generateToken();
    await tx.insert(schema.verificationTokens).values({
      identifier: `${owned ? "join" : "invite"}:${ws.workspaceId}:${userId}:${parsed.role}`,
      token: hashToken(token),
      expires,
    });
    return owned ? { kind: "pending", userId } : { kind: "link", userId, token };
  });

  if (outcome.kind === "refused") {
    redirect(withToastRedirect(MEMBERS_PATH, "That email can't be invited", "error"));
  }
  if (outcome.kind === "member") {
    redirect(withToastRedirect(MEMBERS_PATH, `${parsed.email} is already a member`, "error"));
  }

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "user.invited",
    targetType: "user",
    targetId: outcome.userId,
    targetLabel: parsed.email,
    metadata: {
      role: parsed.role,
      hasExistingAccount: outcome.kind !== "link",
      ...(outcome.kind === "added" ? { addedWithoutAcceptance: true } : {}),
    },
  });

  revalidatePath(MEMBERS_PATH);
  if (outcome.kind === "added") {
    redirect(withToastRedirect(MEMBERS_PATH, `Added ${parsed.email}`));
  }
  if (outcome.kind === "pending") {
    redirect(
      withToastRedirect(
        MEMBERS_PATH,
        `Invited ${parsed.email}. They accept it from their account settings.`,
      ),
    );
  }
  redirect(
    withToastRedirect(
      `${MEMBERS_PATH}?invited=1&token=${outcome.token}`,
      `Invited ${parsed.email}. Share the link below.`,
    ),
  );
}

export async function revokeInvite(userId: string): Promise<void> {
  const ws = await requireAdmin();
  if (!isUuid(userId)) throw new Error("invite not found");

  const removed = await db().transaction(async (tx) => {
    const rows = await tx
      .delete(schema.verificationTokens)
      .where(inArray(schema.verificationTokens.identifier, identifiersFor(ws.workspaceId, userId)))
      .returning({ identifier: schema.verificationTokens.identifier });
    if (rows.length === 0) return rows;

    // The placeholder row an invite created would otherwise hold the email
    // forever. It stays while another workspace's invite still points at it.
    await tx
      .delete(schema.users)
      .where(
        and(
          eq(schema.users.id, userId),
          unclaimedAccount,
          sql`NOT EXISTS (SELECT 1 FROM verification_tokens vt WHERE vt.identifier LIKE ${`%:${userId}:%`})`,
        ),
      );
    return rows;
  });
  if (removed.length === 0) throw new Error("invite not found");

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "user.invite_revoked",
    targetType: "user",
    targetId: userId,
  });

  revalidatePath(MEMBERS_PATH);
  redirect(withToastRedirect(MEMBERS_PATH, "Invite revoked", "info"));
}

export async function changeMemberRole(formData: FormData) {
  const ws = await requireAdmin();
  const parsed = parseOrFlash(changeRoleSchema, Object.fromEntries(formData), MEMBERS_PATH);

  const [updated] = await db()
    .update(schema.workspaceMembers)
    .set({ role: parsed.role })
    .where(
      and(
        eq(schema.workspaceMembers.workspaceId, ws.workspaceId),
        eq(schema.workspaceMembers.userId, parsed.userId),
      ),
    )
    .returning({ userId: schema.workspaceMembers.userId });
  if (!updated) throw new Error("member not found");

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "user.role_changed",
    targetType: "user",
    targetId: parsed.userId,
    metadata: { role: parsed.role },
  });

  redirect(withToastRedirect(MEMBERS_PATH, "Role updated"));
}

export async function removeMember(userId: string): Promise<void> {
  const ws = await requireAdmin();
  if (!isUuid(userId)) throw new Error("member not found");
  if (userId === ws.userId) throw new Error("can't remove yourself");

  const [removed] = await db()
    .delete(schema.workspaceMembers)
    .where(
      and(
        eq(schema.workspaceMembers.workspaceId, ws.workspaceId),
        eq(schema.workspaceMembers.userId, userId),
      ),
    )
    .returning({ userId: schema.workspaceMembers.userId });
  if (!removed) throw new Error("member not found");

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "user.removed",
    targetType: "user",
    targetId: userId,
  });

  revalidatePath(MEMBERS_PATH);
  redirect(withToastRedirect(MEMBERS_PATH, "Member removed", "info"));
}

/**
 * `users.is_active` is one flag for the whole deployment, so it takes an
 * instance operator. A workspace admin's tool is removeMember.
 */
export async function setUserActive(userId: string, active: boolean): Promise<void> {
  const ws = await requireAdmin();
  if (!isOperator(ws.email)) {
    throw new Error("forbidden: accounts are deactivated by the instance operator");
  }
  if (!isUuid(userId)) throw new Error("user not found");
  if (userId === ws.userId) throw new Error("can't deactivate yourself");
  const isActive = z.boolean().parse(active);

  const [updated] = await db()
    .update(schema.users)
    .set({ isActive, updatedAt: new Date() })
    .where(eq(schema.users.id, userId))
    .returning({ email: schema.users.email });
  if (!updated) throw new Error("user not found");

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: isActive ? "user.reactivated" : "user.deactivated",
    targetType: "user",
    targetId: userId,
    targetLabel: updated.email,
  });

  revalidatePath(MEMBERS_PATH);
  redirect(
    withToastRedirect(
      MEMBERS_PATH,
      isActive ? "User reactivated" : "User deactivated",
      isActive ? "success" : "info",
    ),
  );
}

// ---------- Invites for an existing account (signed in) ----------

async function takeJoinInvite(userId: string, workspaceId: string) {
  if (!isUuid(workspaceId)) return null;
  const [row] = await db()
    .delete(schema.verificationTokens)
    .where(
      inArray(
        schema.verificationTokens.identifier,
        ROLES.map((role) => `join:${workspaceId}:${userId}:${role}`),
      ),
    )
    .returning();
  if (!row || row.expires < new Date()) return null;
  return parseIdentifier(row.identifier, "join");
}

export async function acceptWorkspaceInvite(workspaceId: string): Promise<void> {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");
  const userId = session.user.id;

  const invite = await takeJoinInvite(userId, workspaceId);
  if (!invite) {
    redirect(withToastRedirect(ACCOUNT_PATH, "That invite is no longer valid", "error"));
  }

  await db()
    .insert(schema.workspaceMembers)
    .values({ workspaceId: invite.workspaceId, userId, role: invite.role })
    .onConflictDoNothing();

  await logAudit({
    workspaceId: invite.workspaceId,
    actor: { id: userId, email: session.user.email },
    action: "user.invite_accepted",
    targetType: "user",
    targetId: userId,
    targetLabel: session.user.email,
    metadata: { role: invite.role },
  });

  revalidatePath("/", "layout");
  redirect(
    withToastRedirect(ACCOUNT_PATH, "Joined. Pick the workspace from the switcher to open it."),
  );
}

export async function declineWorkspaceInvite(workspaceId: string): Promise<void> {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");
  await takeJoinInvite(session.user.id, workspaceId);
  revalidatePath(ACCOUNT_PATH);
  redirect(withToastRedirect(ACCOUNT_PATH, "Invite declined", "info"));
}

// ---------- Invite consumption (public — no auth) ----------

const acceptInviteSchema = z
  .object({
    name: name(),
    password: password(),
    confirmPassword: z.string().max(LIMITS.passwordMax),
  })
  .refine((d) => d.password === d.confirmPassword, {
    message: "passwords don't match",
    path: ["confirmPassword"],
  });

class InviteGone extends Error {}

/**
 * Sets the first password on an invited account and joins it to the invite's
 * workspace. Single use: the token row is deleted in the same transaction, and
 * the password is written only while the account is still unclaimed.
 */
export async function acceptInvite(token: string, formData: FormData) {
  if (!inviteToken.safeParse(token).success) notFound();
  const path = `/invite/${token}`;

  const limit = await hitRateLimit(`invite-accept:${await clientIp()}`, 10, 60 * 60);
  if (!limit.allowed) {
    redirect(withToastRedirect(path, "Too many attempts. Try again later.", "error"));
  }

  const parsed = parseOrFlash(acceptInviteSchema, Object.fromEntries(formData), path);
  const tokenHash = hashToken(token);

  const [pending] = await db()
    .select({ expires: schema.verificationTokens.expires })
    .from(schema.verificationTokens)
    .where(eq(schema.verificationTokens.token, tokenHash))
    .limit(1);
  if (!pending || pending.expires < new Date()) notFound();

  const newHash = await hashPassword(parsed.password);

  let accepted: { workspaceId: string; userId: string; role: Role; email: string };
  try {
    accepted = await db().transaction(async (tx) => {
      const [row] = await tx
        .delete(schema.verificationTokens)
        .where(eq(schema.verificationTokens.token, tokenHash))
        .returning();
      if (!row || row.expires < new Date()) throw new InviteGone();

      const invite = parseIdentifier(row.identifier, "invite");
      if (!invite) throw new InviteGone();

      const [user] = await tx
        .update(schema.users)
        .set({ name: parsed.name, passwordHash: newHash, isActive: true, updatedAt: new Date() })
        .where(and(eq(schema.users.id, invite.userId), unclaimedAccount))
        .returning({ id: schema.users.id, email: schema.users.email });
      if (!user || isOperator(user.email)) throw new InviteGone();

      const [workspace] = await tx
        .select({ id: schema.workspaces.id })
        .from(schema.workspaces)
        .where(eq(schema.workspaces.id, invite.workspaceId))
        .limit(1);
      if (!workspace) throw new InviteGone();

      await tx
        .insert(schema.workspaceMembers)
        .values({ workspaceId: invite.workspaceId, userId: user.id, role: invite.role })
        .onConflictDoNothing();

      // Other tenants' links for this account die here: whoever set the
      // password must not inherit an invite addressed to the same email.
      await tx
        .delete(schema.verificationTokens)
        .where(sql`${schema.verificationTokens.identifier} LIKE ${`invite:%:${user.id}:%`}`);

      return { ...invite, email: user.email };
    });
  } catch (err) {
    if (err instanceof InviteGone) {
      redirect(withToastRedirect("/login", "That invite is no longer valid", "error"));
    }
    throw err;
  }

  await logAudit({
    workspaceId: accepted.workspaceId,
    actor: { id: accepted.userId, email: accepted.email },
    action: "user.invite_accepted",
    targetType: "user",
    targetId: accepted.userId,
    targetLabel: accepted.email,
    metadata: { role: accepted.role },
  });

  redirect(withToastRedirect("/login", "Account ready. Sign in with your new password."));
}
