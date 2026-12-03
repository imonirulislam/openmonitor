import { createHash } from "node:crypto";
import { and, db, eq, schema, sql } from "@openmonitor/db";
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Label } from "@openmonitor/ui";
import { inviteToken, isUuid, LIMITS } from "@openmonitor/validators";
import { ActivityIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { acceptInvite, acceptJoinInvite, acceptWorkspaceInvite } from "~/lib/actions/users";
import { sessionState, unclaimedAccount } from "~/lib/workspace";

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
  if (parts.length !== 4 || (parts[0] !== "invite" && parts[0] !== "join")) notFound();
  const [kind, workspaceId, userId, role] = parts;
  if (!isUuid(workspaceId) || !isUuid(userId)) notFound();

  const [workspace] = await db()
    .select({ name: schema.workspaces.name })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, workspaceId))
    .limit(1);
  if (!workspace) notFound();

  if (kind === "join") {
    return (
      <JoinExisting
        token={token}
        workspace={{ id: workspaceId, name: workspace.name }}
        userId={userId}
        role={role}
      />
    );
  }

  // An `invite` link only ever sets a first password; the action enforces the same.
  const [user] = await db()
    .select({ email: schema.users.email, name: schema.users.name })
    .from(schema.users)
    .where(and(eq(schema.users.id, userId), unclaimedAccount))
    .limit(1);
  if (!user) return <Expired />;

  return (
    <Shell>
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
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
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
      {children}
    </main>
  );
}

/**
 * A link for an account somebody already owns. Holding it is not enough (the
 * inviting admin saw it first): the owner's session or password accepts.
 */
async function JoinExisting({
  token,
  workspace,
  userId,
  role,
}: {
  token: string;
  workspace: { id: string; name: string };
  userId: string;
  role: string | undefined;
}) {
  const state = await sessionState();
  const signedInAsInvitee = state.status === "live" && state.user.id === userId;
  const [account] = await db()
    .select({ hasPassword: sql<boolean>`${schema.users.passwordHash} IS NOT NULL` })
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .limit(1);
  if (!account) return <Expired />;

  return (
    <Shell>
      <Card>
        <CardHeader>
          <CardTitle>Join {workspace.name}</CardTitle>
          <p className="text-muted-foreground text-sm">
            This invite is for an existing account, as <span className="font-mono">{role}</span>.
          </p>
        </CardHeader>
        <CardContent className="pt-0">
          {signedInAsInvitee ? (
            <form action={acceptWorkspaceInvite.bind(null, token)}>
              <Button type="submit" className="w-full">
                Accept invite
              </Button>
            </form>
          ) : account.hasPassword ? (
            <form action={acceptJoinInvite.bind(null, token)} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="password">Your account password</Label>
                <Input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  maxLength={LIMITS.passwordMax}
                  required
                />
              </div>
              <Button type="submit">Sign in and accept</Button>
            </form>
          ) : (
            <p className="text-muted-foreground text-sm">
              <Link
                href={`/login?callbackUrl=${encodeURIComponent(`/invite/${token}`)}`}
                className="text-foreground underline"
              >
                Sign in
              </Link>{" "}
              to the invited account, then open this link again to accept.
            </p>
          )}
        </CardContent>
      </Card>
    </Shell>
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
