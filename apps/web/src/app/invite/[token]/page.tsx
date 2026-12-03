import { createHash } from "node:crypto";
import { and, db, eq, schema } from "@openmonitor/db";
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Label } from "@openmonitor/ui";
import { inviteToken, isUuid, LIMITS } from "@openmonitor/validators";
import { ActivityIcon } from "lucide-react";
import { notFound } from "next/navigation";
import { acceptInvite } from "~/lib/actions/users";
import { unclaimedAccount } from "~/lib/workspace";

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!inviteToken.safeParse(token).success) notFound();

  // Only the SHA-256 of a link is stored.
  const [row] = await db()
    .select()
    .from(schema.verificationTokens)
    .where(eq(schema.verificationTokens.token, createHash("sha256").update(token).digest("hex")))
    .limit(1);

  if (!row) notFound();
  if (row.expires < new Date()) {
    return <Expired />;
  }

  const parts = row.identifier.split(":");
  if (parts.length !== 4 || parts[0] !== "invite") notFound();
  const [, workspaceId, userId, role] = parts;
  if (!isUuid(workspaceId) || !isUuid(userId)) notFound();

  const [workspace] = await db()
    .select({ name: schema.workspaces.name })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, workspaceId))
    .limit(1);
  // A link only ever sets a first password; the action enforces the same.
  const [user] = await db()
    .select({ email: schema.users.email, name: schema.users.name })
    .from(schema.users)
    .where(and(eq(schema.users.id, userId), unclaimedAccount))
    .limit(1);

  if (!workspace) notFound();
  if (!user) return <Expired />;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-sm flex-col justify-center px-6">
      <div className="mb-8 flex items-center gap-3">
        <div className="flex size-9 items-center justify-center rounded-md bg-foreground text-background">
          <ActivityIcon className="size-5" />
        </div>
        <div className="flex flex-col">
          <h1 className="font-semibold text-base leading-none">OpenMonitor</h1>
          <p className="text-muted-foreground text-xs">Accept invitation</p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Join {workspace.name}</CardTitle>
          <p className="text-muted-foreground text-sm">
            You've been invited as <span className="font-mono">{role}</span>. Set a password and
            you're in.
          </p>
        </CardHeader>
        <CardContent className="pt-0">
          <form action={acceptInvite.bind(null, token)} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="email">Email</Label>
              <Input id="email" value={user.email} disabled readOnly />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="name">Display name</Label>
              <Input
                id="name"
                name="name"
                required
                maxLength={LIMITS.name}
                defaultValue={user.name ?? ""}
                placeholder="Your name"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="new-password"
                minLength={LIMITS.passwordMin}
                maxLength={LIMITS.passwordMax}
                required
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="confirmPassword">Confirm password</Label>
              <Input
                id="confirmPassword"
                name="confirmPassword"
                type="password"
                autoComplete="new-password"
                minLength={LIMITS.passwordMin}
                maxLength={LIMITS.passwordMax}
                required
              />
            </div>
            <Button type="submit">Create account</Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}

function Expired() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-sm flex-col justify-center px-6">
      <Card>
        <CardHeader>
          <CardTitle>Invite expired</CardTitle>
          <p className="text-muted-foreground text-sm">
            This invite link is no longer valid. Ask your workspace admin to send a new one.
          </p>
        </CardHeader>
      </Card>
    </main>
  );
}
