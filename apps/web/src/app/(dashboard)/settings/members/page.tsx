import { db, desc, eq, inArray, schema, sql } from "@openmonitor/db";
import {
  Button,
  Card,
  FormCard,
  FormCardContent,
  FormCardDescription,
  FormCardFooter,
  FormCardFooterInfo,
  FormCardHeader,
  FormCardTitle,
  Input,
  Label,
  SectionDescription,
  SectionHeader,
  SectionLabel,
  SectionTitle,
  Select,
} from "@openmonitor/ui";
import { inviteToken, isUuid, LIMITS } from "@openmonitor/validators";
import { headers } from "next/headers";
import { CopyButton } from "~/components/copy-button";
import { MembersTable } from "~/components/members-table";
import { inviteMember, revokeInvite } from "~/lib/actions/users";
import { isOperator } from "~/lib/operator";
import { getCurrentWorkspace } from "~/lib/workspace";

export default async function MembersPage({
  searchParams,
}: {
  searchParams: Promise<{ invited?: string; token?: string }>;
}) {
  const { invited, token } = await searchParams;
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

  // Build the invite link from the request host so it works on whatever
  // hostname the admin app is served from (localhost, custom domain, etc).
  let inviteUrl: string | null = null;
  if (isAdmin && invited && inviteToken.safeParse(token).success) {
    const h = await headers();
    const proto = h.get("x-forwarded-proto") ?? "http";
    const host = h.get("host") ?? "localhost:5001";
    inviteUrl = `${proto}://${host}/invite/${token}`;
  }

  return (
    <div className="flex flex-col gap-6">
      <SectionHeader>
        <SectionTitle>Members</SectionTitle>
        <SectionDescription>
          Who can reach this workspace and what they're allowed to do. Invites expire after seven
          days.
        </SectionDescription>
      </SectionHeader>

      {inviteUrl ? (
        <Card className="border-success/30 bg-success/5 p-4">
          <p className="font-medium text-sm">Invite link ready</p>
          <p className="mt-1 text-muted-foreground text-xs">
            Share this link with the new member. It expires in 7 days. They'll set their own
            password on first visit.
          </p>
          <div className="mt-3 flex items-center gap-2 rounded-md border border-border bg-background p-2 font-mono text-xs">
            <span className="flex-1 truncate">{inviteUrl}</span>
            <CopyButton value={inviteUrl} />
          </div>
        </Card>
      ) : null}

      {isAdmin ? (
        <FormCard asForm action={inviteMember}>
          <FormCardHeader>
            <FormCardTitle>Invite member</FormCardTitle>
            <FormCardDescription>
              Someone new gets a one-time link to set a password, which you pass on yourself.
              Someone who already has an account accepts the invite from their own account settings;
              no link is created for them.
            </FormCardDescription>
          </FormCardHeader>
          <FormCardContent>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="email">Email</Label>
                <Input id="email" name="email" type="email" maxLength={LIMITS.email} required />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="role">Role</Label>
                <Select id="role" name="role" defaultValue="viewer">
                  <option value="viewer">Viewer (read-only)</option>
                  <option value="editor">Editor (manage monitors / incidents)</option>
                  <option value="admin">Admin (workspace + members)</option>
                </Select>
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="name">Display name (optional)</Label>
              <Input
                id="name"
                name="name"
                maxLength={LIMITS.name}
                placeholder="Leave blank to let them choose"
              />
            </div>
          </FormCardContent>
          <FormCardFooter>
            <FormCardFooterInfo>Invite links expire in 7 days.</FormCardFooterInfo>
            <Button type="submit">Send invite</Button>
          </FormCardFooter>
        </FormCard>
      ) : null}

      {pending.length > 0 ? (
        <div className="flex flex-col gap-3">
          <SectionLabel>Pending invites ({pending.length})</SectionLabel>
          <Card className="divide-y divide-border">
            {pending.map((p) => (
              <div key={p.userId} className="flex items-center justify-between gap-3 px-4 py-2">
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-xs">{p.email}</span>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {p.role} · {p.hasAccount ? "accepts from their account" : "invite link"}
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
  hasAccount: boolean;
  expired: boolean;
};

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
    const [kind, , userId, role] = t.identifier.split(":");
    if (!isUuid(userId) || !role) return [];
    return [{ userId, role, hasAccount: kind === "join", expired: t.expires < new Date() }];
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
