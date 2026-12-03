import { db, desc, eq, inArray, schema, sql } from "@openmonitor/db";
import {
  Button,
  Card,
  SectionDescription,
  SectionHeader,
  SectionLabel,
  SectionTitle,
} from "@openmonitor/ui";
import { isUuid } from "@openmonitor/validators";
import { InviteMemberForm } from "~/components/invite-member-form";
import { MembersTable } from "~/components/members-table";
import { revokeInvite } from "~/lib/actions/users";
import { isOperator } from "~/lib/operator";
import { getCurrentWorkspace } from "~/lib/workspace";

export default async function MembersPage() {
  const ws = await getCurrentWorkspace();
  const isAdmin = ws.role === "admin";

  const members = await db()
    .select({
      userId: schema.users.id,
      email: schema.users.email,
      name: schema.users.name,
      isActive: schema.users.isActive,
      lastLoginAt: schema.users.lastLoginAt,
      role: schema.workspaceMembers.role,
      memberSince: schema.workspaceMembers.createdAt,
    })
    .from(schema.workspaceMembers)
    .innerJoin(schema.users, eq(schema.users.id, schema.workspaceMembers.userId))
    .where(eq(schema.workspaceMembers.workspaceId, ws.workspaceId))
    .orderBy(desc(schema.workspaceMembers.createdAt));

  const pending = isAdmin ? await pendingInvites(ws.workspaceId) : [];
  const canSetActive = isAdmin && isOperator(ws.email);

  return (
    <div className="flex flex-col gap-6">
      <SectionHeader>
        <SectionTitle>Members</SectionTitle>
        <SectionDescription>
          Who can reach this workspace and what they're allowed to do. Invites expire after seven
          days.
        </SectionDescription>
      </SectionHeader>

      {isAdmin ? <InviteMemberForm /> : null}

      {pending.length > 0 ? (
        <div className="flex flex-col gap-3">
          <SectionLabel>Pending invites ({pending.length})</SectionLabel>
          <Card className="divide-y divide-border">
            {pending.map((p) => (
              <div key={p.userId} className="flex items-center justify-between gap-3 px-4 py-2">
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-xs">{p.email}</span>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {p.role}
                    {p.expired ? " · expired" : ""}
                  </span>
                </div>
                <form action={revokeInvite.bind(null, p.userId)}>
                  <Button variant="ghost" size="sm" type="submit" className="text-xs">
                    Revoke
                  </Button>
                </form>
              </div>
            ))}
          </Card>
        </div>
      ) : null}

      <div className="flex flex-col gap-3">
        <SectionLabel>Current members ({members.length})</SectionLabel>
        <MembersTable
          rows={members.map((m) => ({
            userId: m.userId,
            email: m.email,
            name: m.name ?? null,
            role: m.role as "admin" | "editor" | "viewer",
            isActive: m.isActive ?? false,
            lastLoginAt: m.lastLoginAt?.toISOString() ?? null,
            isSelf: m.userId === ws.userId,
            canEdit: isAdmin && m.userId !== ws.userId,
            canSetActive,
          }))}
        />
      </div>
    </div>
  );
}

type PendingInvite = {
  userId: string;
  email: string;
  role: string;
  expired: boolean;
};

/**
/** Invites live in verification_tokens as `<invite|join>:<workspace>:<user>:<role>`. */
async function pendingInvites(workspaceId: string): Promise<PendingInvite[]> {
  const tokens = await db()
    .select({
      identifier: schema.verificationTokens.identifier,
      expires: schema.verificationTokens.expires,
    })
    .from(schema.verificationTokens)
    .where(
      sql`${schema.verificationTokens.identifier} LIKE ${`invite:${workspaceId}:%`} OR ${schema.verificationTokens.identifier} LIKE ${`join:${workspaceId}:%`}`,
    );

  const parsed = tokens.flatMap((t) => {
    const [, , userId, role] = t.identifier.split(":");
    if (!isUuid(userId) || !role) return [];
    return [{ userId, role, expired: t.expires < new Date() }];
  });
  if (parsed.length === 0) return [];

  const users = await db()
    .select({ id: schema.users.id, email: schema.users.email })
    .from(schema.users)
    .where(
      inArray(
        schema.users.id,
        parsed.map((p) => p.userId),
      ),
    );
  const emails = new Map(users.map((u) => [u.id, u.email]));
  return parsed.flatMap((p) => {
    const email = emails.get(p.userId);
    return email ? [{ ...p, email }] : [];
  });
}
