"use client";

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
  Select,
} from "@openmonitor/ui";
import { LIMITS } from "@openmonitor/validators";
import { useActionState } from "react";
import { CopyButton } from "~/components/copy-button";
import { inviteMember } from "~/lib/actions/users";

export function InviteMemberForm() {
  const [state, action, pending] = useActionState(inviteMember, null);

  return (
    <div className="flex flex-col gap-4">
      {state?.ok ? (
        <Card className="border-success/30 bg-success/5 p-4" aria-live="polite">
          <p className="font-medium text-sm">Invite link for {state.email}</p>
          <p className="mt-1 text-muted-foreground text-xs">
            Copy it now and pass it on yourself; it can't be shown again. It works once and expires
            in 7 days. Someone new sets a password with it, someone who already has an account
            confirms it's them.
          </p>
          <div className="mt-3 flex items-center gap-2 rounded-md border border-border bg-background p-2 font-mono text-xs">
            <span className="flex-1 truncate">{state.secret}</span>
            <CopyButton value={state.secret} />
          </div>
        </Card>
      ) : null}
      <FormCard>
        <form action={action}>
          <FormCardHeader>
            <FormCardTitle>Invite member</FormCardTitle>
            <FormCardDescription>
              Creates a one-time link for that email. Nothing is shared with them until they accept.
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
            {state && !state.ok ? (
              <p role="alert" className="text-destructive text-sm">
                {state.error}
              </p>
            ) : null}
          </FormCardContent>
          <FormCardFooter>
            <FormCardFooterInfo>Invite links expire in 7 days.</FormCardFooterInfo>
            <Button type="submit" disabled={pending}>
              Create invite link
            </Button>
          </FormCardFooter>
        </form>
      </FormCard>
    </div>
  );
}
