import { Button, Card, CardContent, CardHeader, CardTitle, Input, Label } from "@openmonitor/ui";
import { LIMITS } from "@openmonitor/validators";
import { slugOrUndefined } from "~/lib/request-host";
import { submitUnlock } from "./actions";

const ERRORS: Record<string, string> = {
  "1": "Wrong password",
  "2": "Too many attempts. Try again in a minute.",
};

export default async function UnlockPage({
  searchParams,
}: {
  searchParams: Promise<{ workspace?: string; page?: string; error?: string }>;
}) {
  const sp = await searchParams;
  const error = typeof sp.error === "string" ? ERRORS[sp.error] : undefined;

  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-6 px-4 py-16">
      <Card>
        <CardHeader>
          <CardTitle>This status page is private</CardTitle>
        </CardHeader>
        <CardContent>
          <form action={submitUnlock} className="flex flex-col gap-3">
            <input type="hidden" name="workspace" value={slugOrUndefined(sp.workspace) ?? ""} />
            <input type="hidden" name="page" value={slugOrUndefined(sp.page) ?? ""} />
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                name="password"
                type="password"
                maxLength={LIMITS.passwordMax}
                autoFocus
                required
              />
            </div>
            {error ? <p className="text-destructive text-sm">{error}</p> : null}
            <Button type="submit">Unlock</Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
