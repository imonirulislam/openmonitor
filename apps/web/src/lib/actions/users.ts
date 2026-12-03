"use server";

import { createHash, randomBytes } from "node:crypto";
import { hashPassword, verifyPassword } from "@openmonitor/auth/password";
import { and, db, eq, hitRateLimit, inArray, schema, sql } from "@openmonitor/db";
import { withToastRedirect } from "@openmonitor/ui";
import {
  email,
  inviteToken,
  isUuid,
  LIMITS,
  loginPassword,
  name,
  password,
  uuid,
} from "@openmonitor/validators";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { AuthError } from "next-auth";
import { z } from "zod";
import { signIn } from "~/auth";
import { logAudit } from "~/lib/audit";
import { clientIp } from "~/lib/client-ip";
import { isOperator } from "~/lib/operator";
import { isUniqueViolation } from "~/lib/pg-errors";
import {
  getCurrentUser,
  getCurrentWorkspace,
  requireAdmin,
  unclaimedAccount,
} from "~/lib/workspace";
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
  const now = new Date();
  await db()
    .update(schema.users)
    .set({ passwordHash: newHash, sessionsValidAfter: now, updatedAt: now })
    .where(eq(schema.users.id, ws.userId));

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "user.password_changed",
    targetType: "user",
    targetId: ws.userId,
    targetLabel: ws.email,
  });

  // Every session issued before `now` is dead, this one included; sign it in again.
  try {
    await signIn("credentials", {
      email: ws.email,
      password: parsed.newPassword,
      redirect: false,
    });
  } catch (err) {
    if (!(err instanceof AuthError)) throw err;
    redirect(withToastRedirect("/login", "Password changed, sign in again"));
  }

  redirect(withToastRedirect(ACCOUNT_PATH, "Password updated. Other sessions were signed out."));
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
 * Both kinds carry the SHA-256 of a link token. `invite` is the only kind that
 * can set a password, so it is only ever written for an unclaimed account (see
 * `unclaimedAccount`). `join` is a pending membership for an account somebody
 * already owns: its link only works for that account's session or password.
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

export type InviteMemberState =
  | { ok: true; secret: string; email: string }
  | { ok: false; error: string }
  | null;

type InviteOutcome =
  | { kind: "refused" }
  | { kind: "member" }
  | { kind: "link"; userId: string; token: string };

async function appOrigin(): Promise<string> {
  const configured = process.env.AUTH_URL ?? process.env.NEXT_PUBLIC_APP_URL;
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {}
  }
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host") ?? "localhost:5001"}`;
}

/**
 * Invites an email into the current workspace. Nothing is granted here: the
 * membership row is written when the invite is accepted, from the invite's own
 * workspace and role.
 *
 * Every invite returns a link. Its page shows the inviter whether the email
 * already has an account; that is accepted, not hidden. Only an `invite` link
 * can set a password, and only on an unclaimed account. A `join` link makes
 * the account's owner prove who they are before the membership is written.
 */
export async function inviteMember(
  _prev: InviteMemberState,
  formData: FormData,
): Promise<InviteMemberState> {
  const ws = await requireAdmin();
  const result = inviteSchema.safeParse(Object.fromEntries(formData));
  if (!result.success) {
    return { ok: false, error: result.error.issues[0]?.message ?? "Validation failed" };
  }
  const parsed = result.data;

  const limit = await hitRateLimit(`invite:${ws.userId}`, 50, 60 * 60);
  if (!limit.allowed) return { ok: false, error: "Too many invites. Try again later." };

  let outcome: InviteOutcome;
  try {
    outcome = await db().transaction(async (tx): Promise<InviteOutcome> => {
      const [existing] = await tx
        .select({ id: schema.users.id, unclaimed: sql<boolean>`${unclaimedAccount}` })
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
        .where(
          inArray(schema.verificationTokens.identifier, identifiersFor(ws.workspaceId, userId)),
        );

      const token = generateToken();
      await tx.insert(schema.verificationTokens).values({
        identifier: `${owned ? "join" : "invite"}:${ws.workspaceId}:${userId}:${parsed.role}`,
        token: hashToken(token),
        expires: new Date(Date.now() + INVITE_TTL_MS),
      });
      return { kind: "link", userId, token };
    });
  } catch (err) {
    if (isUniqueViolation(err))
      return { ok: false, error: "Couldn't create the invite. Try again." };
    throw err;
  }

  if (outcome.kind === "refused") return { ok: false, error: "That email can't be invited" };
  if (outcome.kind === "member") {
    return { ok: false, error: `${parsed.email} is already a member` };
  }

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "user.invited",
    targetType: "user",
    targetId: outcome.userId,
    targetLabel: parsed.email,
    metadata: { role: parsed.role },
  });

  revalidatePath(MEMBERS_PATH);
  return {
    ok: true,
    secret: `${await appOrigin()}/invite/${outcome.token}`,
    email: parsed.email,
  };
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

type AdminGuardResult = "ok" | "not-found" | "not-admin" | "last-admin";

const ADMIN_GUARD_ERRORS: Record<Exclude<AdminGuardResult, "ok">, string> = {
  "not-found": "That member is no longer in this workspace",
  "not-admin": "You are no longer an admin of this workspace",
  "last-admin": "A workspace needs at least one admin",
};

/**
 * Changes or removes one membership (`role: null` removes) under a lock on the
 * workspace's admin rows, so two admins demoting each other cannot both win.
 */
async function changeMembership(
  ws: { workspaceId: string; userId: string },
  targetId: string,
  role: Role | null,
): Promise<AdminGuardResult> {
  return db().transaction(async (tx) => {
    const member = and(
      eq(schema.workspaceMembers.workspaceId, ws.workspaceId),
      eq(schema.workspaceMembers.userId, targetId),
    );
    // Plain rows, counted here: Postgres refuses FOR UPDATE on an aggregate.
    const admins = await tx
      .select({ userId: schema.workspaceMembers.userId })
      .from(schema.workspaceMembers)
      .where(
        and(
          eq(schema.workspaceMembers.workspaceId, ws.workspaceId),
          eq(schema.workspaceMembers.role, "admin"),
        ),
      )
      .for("update");
    if (!admins.some((a) => a.userId === ws.userId)) return "not-admin";

    const remaining = role === "admin" ? admins : admins.filter((a) => a.userId !== targetId);
    if (remaining.length === 0) return "last-admin";

    const changed = role
      ? await tx
          .update(schema.workspaceMembers)
          .set({ role })
          .where(member)
          .returning({ userId: schema.workspaceMembers.userId })
      : await tx
          .delete(schema.workspaceMembers)
          .where(member)
          .returning({ userId: schema.workspaceMembers.userId });
    return changed.length > 0 ? "ok" : "not-found";
  });
}

export async function changeMemberRole(formData: FormData) {
  const ws = await requireAdmin();
  const parsed = parseOrFlash(changeRoleSchema, Object.fromEntries(formData), MEMBERS_PATH);
  if (parsed.userId === ws.userId) {
    redirect(withToastRedirect(MEMBERS_PATH, "You can't change your own role", "error"));
  }

  const result = await changeMembership(ws, parsed.userId, parsed.role);
  if (result !== "ok") {
    redirect(withToastRedirect(MEMBERS_PATH, ADMIN_GUARD_ERRORS[result], "error"));
  }

  await logAudit({
    workspaceId: ws.workspaceId,
    actor: ws,
    action: "user.role_changed",
    targetType: "user",
    targetId: parsed.userId,
    metadata: { role: parsed.role },
  });

  revalidatePath(MEMBERS_PATH);
  redirect(withToastRedirect(MEMBERS_PATH, "Role updated"));
}

export async function removeMember(userId: string): Promise<void> {
  const ws = await requireAdmin();
  if (!isUuid(userId)) throw new Error("member not found");
  if (userId === ws.userId) throw new Error("can't remove yourself");

  const result = await changeMembership(ws, userId, null);
  if (result !== "ok") {
    redirect(withToastRedirect(MEMBERS_PATH, ADMIN_GUARD_ERRORS[result], "error"));
  }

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

  const now = new Date();
  const [updated] = await db()
    .update(schema.users)
    .set({ isActive, updatedAt: now, ...(isActive ? {} : { sessionsValidAfter: now }) })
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

// ---------- Invites for an existing account ----------

/**
 * Consumes the `join` row behind a link and writes the membership it names.
 * The link is required as well as the account: emails are never verified, so
 * whoever registered the invited address first must not be able to accept.
 */
async function acceptJoin(userId: string, token: string) {
  const tokenHash = hashToken(token);
  const [row] = await db()
    .select()
    .from(schema.verificationTokens)
    .where(eq(schema.verificationTokens.token, tokenHash))
    .limit(1);
  const pending = row && row.expires >= new Date() ? parseIdentifier(row.identifier, "join") : null;
  if (!row || !pending || pending.userId !== userId) return null;

  return db().transaction(async (tx) => {
    const [taken] = await tx
      .delete(schema.verificationTokens)
      .where(
        and(
          eq(schema.verificationTokens.token, tokenHash),
          eq(schema.verificationTokens.identifier, row.identifier),
        ),
      )
      .returning({ identifier: schema.verificationTokens.identifier });
    if (!taken) return null;
    await tx
      .insert(schema.workspaceMembers)
      .values({ workspaceId: pending.workspaceId, userId, role: pending.role })
      .onConflictDoNothing();
    return pending;
  });
}

export async function acceptWorkspaceInvite(token: string): Promise<void> {
  const user = await getCurrentUser();

  const invite = inviteToken.safeParse(token).success ? await acceptJoin(user.id, token) : null;
  if (!invite) {
    redirect(withToastRedirect(ACCOUNT_PATH, "That invite is no longer valid", "error"));
  }

  await logAudit({
    workspaceId: invite.workspaceId,
    actor: { id: user.id, email: user.email },
    action: "user.invite_accepted",
    targetType: "user",
    targetId: user.id,
    targetLabel: user.email,
    metadata: { role: invite.role },
  });

  revalidatePath("/", "layout");
  redirect(
    withToastRedirect(ACCOUNT_PATH, "Joined. Pick the workspace from the switcher to open it."),
  );
}

export async function declineWorkspaceInvite(workspaceId: string): Promise<void> {
  const user = await getCurrentUser();
  if (isUuid(workspaceId)) {
    await db()
      .delete(schema.verificationTokens)
      .where(
        inArray(
          schema.verificationTokens.identifier,
          ROLES.map((role) => `join:${workspaceId}:${user.id}:${role}`),
        ),
      );
  }
  revalidatePath(ACCOUNT_PATH);
  redirect(withToastRedirect(ACCOUNT_PATH, "Invite declined", "info"));
}

const joinWithPasswordSchema = z.object({ password: loginPassword() });

/**
 * Accepts a `join` link without a session, on the account's own password. An
 * account with no workspace cannot sign in, so this is its only way to accept.
 * The link alone proves nothing: its first reader is the admin who made it.
 */
export async function acceptJoinInvite(token: string, formData: FormData) {
  if (!inviteToken.safeParse(token).success) notFound();
  const path = `/invite/${token}`;

  const perIp = await hitRateLimit(`invite-accept:${await clientIp()}`, 10, 60 * 60);
  if (!perIp.allowed) {
    redirect(withToastRedirect(path, "Too many attempts. Try again later.", "error"));
  }
  const parsed = parseOrFlash(joinWithPasswordSchema, Object.fromEntries(formData), path);

  const [row] = await db()
    .select()
    .from(schema.verificationTokens)
    .where(eq(schema.verificationTokens.token, hashToken(token)))
    .limit(1);
  const pending = row && row.expires >= new Date() ? parseIdentifier(row.identifier, "join") : null;
  if (!pending) notFound();

  const perAccount = await hitRateLimit(`join-accept:${pending.userId}`, 5, 15 * 60);
  if (!perAccount.allowed) {
    redirect(withToastRedirect(path, "Too many attempts. Try again later.", "error"));
  }

  const [user] = await db()
    .select({
      id: schema.users.id,
      email: schema.users.email,
      passwordHash: schema.users.passwordHash,
      isActive: schema.users.isActive,
    })
    .from(schema.users)
    .where(eq(schema.users.id, pending.userId))
    .limit(1);
  const ok =
    !!user?.passwordHash &&
    !!user.isActive &&
    (await verifyPassword(user.passwordHash, parsed.password));
  if (!user || !ok) {
    redirect(withToastRedirect(path, "Incorrect password", "error"));
  }

  const invite = await acceptJoin(user.id, token);
  if (!invite) {
    redirect(withToastRedirect("/login", "That invite is no longer valid", "error"));
  }

  await logAudit({
    workspaceId: invite.workspaceId,
    actor: { id: user.id, email: user.email },
    action: "user.invite_accepted",
    targetType: "user",
    targetId: user.id,
    targetLabel: user.email,
    metadata: { role: invite.role },
  });

  try {
    await signIn("credentials", {
      email: user.email,
      password: parsed.password,
      redirectTo: "/",
    });
  } catch (err) {
    if (!(err instanceof AuthError)) throw err;
    redirect(withToastRedirect("/login", "Joined. Sign in to continue."));
  }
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
  const now = new Date();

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
        .set({
          name: parsed.name,
          passwordHash: newHash,
          isActive: true,
          sessionsValidAfter: now,
          updatedAt: now,
        })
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
