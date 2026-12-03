"use server";

import { hashPassword } from "@openmonitor/auth/password";
import { and, db, eq, hitRateLimit, schema, sql } from "@openmonitor/db";
import { withToastRedirect } from "@openmonitor/ui";
import { email, name, password } from "@openmonitor/validators";
import { redirect } from "next/navigation";
import { z } from "zod";
import { signIn } from "~/auth";
import { logAudit } from "~/lib/audit";
import { clientIp } from "~/lib/client-ip";
import { isOperator } from "~/lib/operator";
import { isUniqueViolation } from "~/lib/pg-errors";
import { signupsEnabled } from "~/lib/signups";
import { newWorkspaceSlug, unclaimedAccount } from "~/lib/workspace";
import { parseOrFlash } from "~/lib/zod-flash";

const PATH = "/signup";

const signupSchema = z.object({
  email: email(),
  password: password(),
  workspaceName: name(),
  slug: newWorkspaceSlug(),
});

class EmailTaken extends Error {}

/**
 * Account + first workspace in one transaction, then sign in. `admin` here is
 * admin of that workspace only; OPERATOR_EMAILS stays out of reach.
 */
export async function signUp(formData: FormData) {
  if (!signupsEnabled()) {
    redirect(withToastRedirect("/login", "Signups are closed on this instance", "error"));
  }

  const ip = await clientIp();
  const attempts = await hitRateLimit(`signup-attempt:${ip}`, 30, 60 * 60);
  if (!attempts.allowed) {
    redirect(withToastRedirect(PATH, "Too many attempts. Try again later.", "error"));
  }

  const parsed = parseOrFlash(signupSchema, Object.fromEntries(formData), PATH);
  const email = parsed.email;

  // Operator accounts come from the bootstrap script only. Nothing here proves
  // the mailbox, so signing up as one would hand out the deployment.
  if (isOperator(email)) {
    redirect(withToastRedirect(PATH, "That email can't be used to sign up", "error"));
  }

  // Readable messages for the common case; the unique indexes are the real guard.
  // A row an invite left behind is not an account yet, so it does not hold the email.
  const [existing] = await db()
    .select({ id: schema.users.id, unclaimed: sql<boolean>`${unclaimedAccount}` })
    .from(schema.users)
    .where(eq(schema.users.email, email))
    .limit(1);
  if (existing && !existing.unclaimed) {
    redirect(withToastRedirect(PATH, "That email already has an account", "error"));
  }

  // The slug names the status page (its subdomain) and the workspace. Both are
  // unique, so both have to be free.
  const [takenPage] = await db()
    .select({ id: schema.statusPages.id })
    .from(schema.statusPages)
    .where(eq(schema.statusPages.slug, parsed.slug))
    .limit(1);
  const [takenWorkspace] = await db()
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, parsed.slug))
    .limit(1);
  if (takenPage || takenWorkspace) {
    redirect(withToastRedirect(PATH, "That address is already taken", "error"));
  }

  const signups = await hitRateLimit(`signup:${ip}`, 5, 60 * 60);
  if (!signups.allowed) {
    redirect(withToastRedirect(PATH, "Too many signups from here. Try again later.", "error"));
  }

  const passwordHash = await hashPassword(parsed.password);

  let created: { userId: string; workspaceId: string };
  try {
    created = await db().transaction(async (tx) => {
      const [user] = existing
        ? await tx
            .update(schema.users)
            .set({
              passwordHash,
              role: "admin",
              isActive: true,
              sessionsValidAfter: new Date(),
              updatedAt: new Date(),
            })
            .where(and(eq(schema.users.id, existing.id), unclaimedAccount))
            .returning({ id: schema.users.id })
        : await tx
            .insert(schema.users)
            .values({ email, passwordHash, role: "admin", isActive: true })
            .returning({ id: schema.users.id });
      if (!user) throw new EmailTaken();

      // Links minted for the placeholder row must not outlive it: whoever
      // signed up owns the account now, and joins other workspaces from inside.
      if (existing) {
        await tx
          .delete(schema.verificationTokens)
          .where(sql`${schema.verificationTokens.identifier} LIKE ${`invite:%:${user.id}:%`}`);
      }

      const [workspace] = await tx
        .insert(schema.workspaces)
        .values({ name: parsed.workspaceName, slug: parsed.slug })
        .returning({ id: schema.workspaces.id });
      if (!workspace) throw new Error("failed to create workspace");

      await tx
        .insert(schema.workspaceMembers)
        .values({ workspaceId: workspace.id, userId: user.id, role: "admin" });

      await tx.insert(schema.statusPages).values({
        workspaceId: workspace.id,
        slug: parsed.slug,
        name: parsed.workspaceName,
        isPublic: true,
      });

      return { userId: user.id, workspaceId: workspace.id };
    });
  } catch (err) {
    if (err instanceof EmailTaken || isUniqueViolation(err)) {
      redirect(withToastRedirect(PATH, "That email or address was just taken", "error"));
    }
    throw err;
  }

  await logAudit({
    workspaceId: created.workspaceId,
    actor: { id: created.userId, email },
    action: "workspace.created",
    targetType: "user",
    targetId: created.workspaceId,
    targetLabel: parsed.workspaceName,
    metadata: { slug: parsed.slug, viaSignup: true },
  });

  // Throws a redirect, so it goes last.
  await signIn("credentials", { email, password: parsed.password, redirectTo: "/" });
}
