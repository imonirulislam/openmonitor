import { and, db, eq, schema } from "@openmonitor/db";
import {
  Badge,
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
  SectionGroupTitle,
  Textarea,
} from "@openmonitor/ui";
import { LIMITS } from "@openmonitor/validators";
import { notFound } from "next/navigation";
import { CopyButton } from "~/components/copy-button";
import { deleteHeartbeat, rotateHeartbeatToken, updateHeartbeat } from "~/lib/actions/heartbeats";
import { heartbeatIdFrom } from "~/lib/resolve-entity";
import { canEdit, getCurrentWorkspace } from "~/lib/workspace";

// A variable key: Next inlines a literal process.env.NEXT_PUBLIC_* at build time,
// and the docker image only gets this one at runtime.
const API_URL_ENV = "NEXT_PUBLIC_API_URL";

export default async function HeartbeatEdit({ params }: { params: Promise<{ id: string }> }) {
  const { id: idOrSlug } = await params;
  const { workspaceId, role } = await getCurrentWorkspace();
  const editable = canEdit(role);
  const id = await heartbeatIdFrom(idOrSlug, workspaceId);
  const [hb] = await db()
    .select()
    .from(schema.heartbeatMonitors)
    .where(
      and(
        eq(schema.heartbeatMonitors.id, id),
        eq(schema.heartbeatMonitors.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!hb) notFound();

  const apiBaseUrl = (process.env[API_URL_ENV] ?? "http://localhost:5002").replace(/\/+$/, "");
  const pingUrl = `${apiBaseUrl}/v1/heartbeats/${editable ? hb.token : "••••••••"}`;

  return (
    <div className="flex flex-col gap-6">
      <header className="flex items-center justify-between">
        <div>
          <SectionGroupTitle>{hb.name}</SectionGroupTitle>
          <p className="mt-1 font-mono text-muted-foreground text-xs">{hb.slug}</p>
        </div>
        <Badge
          variant={
            hb.currentStatus === "up"
              ? "success"
              : hb.currentStatus === "down"
                ? "destructive"
                : "default"
          }
        >
          {hb.currentStatus}
        </Badge>
      </header>

      <FormCard>
        <FormCardHeader>
          <FormCardTitle>Ping URL</FormCardTitle>
          <FormCardDescription>
            curl this URL on your job's normal schedule. Treat the token like a secret.
          </FormCardDescription>
        </FormCardHeader>
        <FormCardContent>
          <div className="flex items-center gap-2">
            <code className="flex-1 truncate rounded border border-border bg-muted/30 px-3 py-2 font-mono text-xs">
              {pingUrl}
            </code>
            {editable ? <CopyButton value={pingUrl} /> : null}
          </div>
          <p className="font-mono text-muted-foreground text-xs">
            Last ping:{" "}
            {hb.lastPingAt ? (
              <LocalTime date={hb.lastPingAt.toISOString()} format="LLL d, HH:mm:ss" />
            ) : (
              "never"
            )}
          </p>
        </FormCardContent>
        <FormCardFooter>
          {editable ? (
            <>
              <FormCardFooterInfo>Rotating invalidates the old URL immediately.</FormCardFooterInfo>
              <form action={rotateHeartbeatToken.bind(null, id)}>
                <Button type="submit" variant="outline">
                  Rotate token
                </Button>
              </form>
            </>
          ) : (
            <FormCardFooterInfo>The token is hidden for viewers.</FormCardFooterInfo>
          )}
        </FormCardFooter>
      </FormCard>

      {editable ? (
        <>
          <FormCard asForm action={updateHeartbeat.bind(null, id)}>
            <FormCardHeader>
              <FormCardTitle>Settings</FormCardTitle>
            </FormCardHeader>
            <FormCardContent>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="slug">Slug</Label>
                <Input
                  id="slug"
                  name="slug"
                  defaultValue={hb.slug}
                  required
                  pattern="[a-z0-9-]+"
                  minLength={2}
                  maxLength={80}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="name">Name</Label>
                <Input
                  id="name"
                  name="name"
                  defaultValue={hb.name}
                  required
                  maxLength={LIMITS.name}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="description">Description</Label>
                <Textarea
                  id="description"
                  name="description"
                  rows={2}
                  maxLength={LIMITS.description}
                  defaultValue={hb.description ?? ""}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="expectedIntervalSeconds">Expected interval (s)</Label>
                  <Input
                    id="expectedIntervalSeconds"
                    name="expectedIntervalSeconds"
                    type="number"
                    defaultValue={hb.expectedIntervalSeconds}
                    min={30}
                    max={86400}
                    required
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="graceSeconds">Grace (s)</Label>
                  <Input
                    id="graceSeconds"
                    name="graceSeconds"
                    type="number"
                    defaultValue={hb.graceSeconds}
                    min={0}
                    max={3600}
                    required
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name="enabled"
                  value="true"
                  defaultChecked={hb.enabled}
                  className="size-4 rounded border-border"
                />
                Enabled
              </label>
            </FormCardContent>
            <FormCardFooter>
              <FormCardFooterInfo>
                Saved settings take effect on the next sweep tick.
              </FormCardFooterInfo>
              <Button type="submit">Save</Button>
            </FormCardFooter>
          </FormCard>

          <FormCard className="border-destructive/30">
            <FormCardHeader>
              <FormCardTitle className="text-destructive">Danger zone</FormCardTitle>
              <FormCardDescription>Permanently delete this heartbeat.</FormCardDescription>
            </FormCardHeader>
            <FormCardFooter className="bg-destructive/5">
              <FormCardFooterInfo>This action cannot be undone.</FormCardFooterInfo>
              <form action={deleteHeartbeat.bind(null, id)}>
                <Button variant="destructive" type="submit">
                  Delete heartbeat
                </Button>
              </form>
            </FormCardFooter>
          </FormCard>
        </>
      ) : null}
    </div>
  );
}
