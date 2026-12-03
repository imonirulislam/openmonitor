import { db, inArray, schema, sql } from "@openmonitor/db";
import {
  Avatar,
  Button,
  FormCard,
  FormCardContent,
  FormCardDescription,
  FormCardFooter,
  FormCardFooterInfo,
  FormCardHeader,
  FormCardTitle,
  Input,
  Label,
  LocalTime,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "@openmonitor/ui";
import { isUuid, LIMITS } from "@openmonitor/validators";
import {
  acceptWorkspaceInvite,
  changeOwnPassword,
  declineWorkspaceInvite,
  updateOwnProfile,
} from "~/lib/actions/users";
import { getCurrentUser, getCurrentWorkspace } from "~/lib/workspace";

export default async function AccountSettingsPage() {
  const [ws, user] = await Promise.all([getCurrentWorkspace(), getCurrentUser()]);
  const invites = await workspaceInvites(user.id);

  return (
    <div className="flex flex-col gap-6">
      <SectionHeader>
        <SectionTitle>Account</SectionTitle>
        <SectionDescription>
          Your identity and password. These follow you across every workspace you belong to.
        </SectionDescription>
      </SectionHeader>

      <div className="flex flex-col gap-6">
        {invites.map((invite) => (
          <FormCard key={invite.workspaceId}>
            <FormCardHeader>
              <FormCardTitle>Join {invite.name}</FormCardTitle>
              <FormCardDescription>
                You've been invited to this workspace as{" "}
                <span className="font-mono">{invite.role}</span>.
              </FormCardDescription>
            </FormCardHeader>
            <FormCardFooter>
              <FormCardFooterInfo>Nothing is shared with them until you accept.</FormCardFooterInfo>
              <div className="flex gap-2">
                <form action={declineWorkspaceInvite.bind(null, invite.workspaceId)}>
                  <Button variant="ghost" type="submit">
                    Decline
                  </Button>
                </form>
                <form action={acceptWorkspaceInvite.bind(null, invite.workspaceId)}>
                  <Button type="submit">Accept</Button>
                </form>
              </div>
            </FormCardFooter>
          </FormCard>
        ))}

        <FormCard asForm action={updateOwnProfile}>
          <FormCardHeader>
            <FormCardTitle>Profile</FormCardTitle>
            <FormCardDescription>
              Your name is what teammates see next to your actions in audit logs and incidents.
            </FormCardDescription>
          </FormCardHeader>
          <FormCardContent>
            <div className="flex items-start gap-4">
              <Avatar
                size="lg"
                name={user.name}
                email={user.email}
                image={user.image}
                className="mt-6"
              />
              <div className="grid flex-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="name">Display name</Label>
                  <Input
                    id="name"
                    name="name"
                    defaultValue={user.name ?? ""}
                    maxLength={LIMITS.name}
                    placeholder={user.email.split("@")[0]}
                    required
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="email">Email</Label>
                  <Input id="email" value={user.email} readOnly disabled />
                  <p className="text-muted-foreground text-xs">
                    Your sign-in identity — it can't be changed here.
                  </p>
                </div>
              </div>
            </div>
            <dl className="flex flex-wrap gap-x-6 gap-y-1 border-border border-t pt-4 text-xs">
              <Meta label="Role here" value={ws.role} />
              <Meta
                label="Last login"
                value={user.lastLoginAt ? <LocalTime date={user.lastLoginAt.toISOString()} /> : "—"}
              />
              <Meta
                label="Joined"
                value={<LocalTime date={user.createdAt.toISOString()} format="LLL d, y" />}
              />
            </dl>
          </FormCardContent>
          <FormCardFooter>
            <FormCardFooterInfo>Visible to everyone in your workspaces.</FormCardFooterInfo>
            <Button type="submit">Save profile</Button>
          </FormCardFooter>
        </FormCard>

        <FormCard asForm action={changeOwnPassword}>
          <FormCardHeader>
            <FormCardTitle>Change password</FormCardTitle>
            <FormCardDescription>
              We don't store the new password in plaintext. Existing sessions stay valid.
            </FormCardDescription>
          </FormCardHeader>
          <FormCardContent>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="currentPassword">Current password</Label>
              <Input
                id="currentPassword"
                name="currentPassword"
                type="password"
                autoComplete="current-password"
                maxLength={LIMITS.passwordMax}
                required
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="newPassword">New password</Label>
                <Input
                  id="newPassword"
                  name="newPassword"
                  type="password"
                  autoComplete="new-password"
                  minLength={LIMITS.passwordMin}
                  maxLength={LIMITS.passwordMax}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="confirmPassword">Confirm</Label>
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
            </div>
          </FormCardContent>
          <FormCardFooter>
            <FormCardFooterInfo>Minimum 8 characters.</FormCardFooterInfo>
            <Button type="submit">Update password</Button>
          </FormCardFooter>
        </FormCard>
      </div>
    </div>
  );
}

function Meta({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-2">
      <dt className="font-mono text-[10px] text-muted-foreground uppercase tracking-wide">
        {label}
      </dt>
      <dd className="font-mono">{value}</dd>
    </div>
  );
}

/** Pending `join:<workspace>:<user>:<role>` rows addressed to this account. */
async function workspaceInvites(
  userId: string,
): Promise<Array<{ workspaceId: string; name: string; role: string }>> {
  const tokens = await db()
    .select({ identifier: schema.verificationTokens.identifier })
    .from(schema.verificationTokens)
    .where(
      sql`${schema.verificationTokens.identifier} LIKE ${`join:%:${userId}:%`} AND ${schema.verificationTokens.expires} > now()`,
    );
  const parsed = tokens.flatMap((t) => {
    const [, workspaceId, , role] = t.identifier.split(":");
    return isUuid(workspaceId) && role ? [{ workspaceId, role }] : [];
  });
  if (parsed.length === 0) return [];

  const workspaces = await db()
    .select({ id: schema.workspaces.id, name: schema.workspaces.name })
    .from(schema.workspaces)
    .where(
      inArray(
        schema.workspaces.id,
        parsed.map((p) => p.workspaceId),
      ),
    );
  const names = new Map(workspaces.map((w) => [w.id, w.name]));
  return parsed.flatMap((p) => {
    const name = names.get(p.workspaceId);
    return name ? [{ ...p, name }] : [];
  });
}
