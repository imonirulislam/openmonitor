import { Button, Card, CardContent, Input, Label } from "@openmonitor/ui";
import { LIMITS } from "@openmonitor/validators";
import { ActivityIcon } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthError, CredentialsSignin } from "next-auth";
import { signIn } from "~/auth";
import { signupsEnabled } from "~/lib/signups";

type LoginParams = {
  error?: string | string[];
  code?: string | string[];
  callbackUrl?: string | string[];
};

const RATE_LIMITED = "Too many sign-in attempts. Try again in a few minutes.";

// Fixed strings only: the query value is attacker-chosen and never rendered.
const ERROR_MESSAGES = new Map([
  ["CredentialsSignin", "Invalid email or password"],
  ["SessionExpired", "Your session has ended. Sign in again."],
  ["AccessDenied", "This account is not allowed to sign in."],
  ["Configuration", "Sign-in is not available right now."],
  ["Verification", "That sign-in link is no longer valid."],
]);

function errorMessage({ error, code }: LoginParams): string | null {
  if (code === "rate_limited") return RATE_LIMITED;
  if (error === undefined) return null;
  return (typeof error === "string" && ERROR_MESSAGES.get(error)) || "Sign-in failed";
}

export default function LoginPage({ searchParams }: { searchParams: Promise<LoginParams> }) {
  return <LoginForm searchParamsPromise={searchParams} />;
}

async function LoginForm({ searchParamsPromise }: { searchParamsPromise: Promise<LoginParams> }) {
  const params = await searchParamsPromise;
  const error = errorMessage(params);
  const callbackUrl = typeof params.callbackUrl === "string" ? params.callbackUrl : "/";

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-sm flex-col justify-center px-6">
      <div className="mb-8 flex items-center gap-3">
        <div className="flex size-9 items-center justify-center rounded-md bg-foreground text-background">
          <ActivityIcon className="size-5" />
        </div>
        <div className="flex flex-col">
          <h1 className="font-semibold text-base leading-none">OpenMonitor</h1>
          <p className="text-muted-foreground text-xs">Admin</p>
        </div>
      </div>

      <Card>
        <CardContent className="pt-5">
          <form
            action={async (formData) => {
              "use server";
              try {
                await signIn("credentials", {
                  email: formData.get("email"),
                  password: formData.get("password"),
                  redirectTo: callbackUrl,
                });
              } catch (err) {
                // Called from an action, Auth.js throws a failed sign-in instead of redirecting.
                if (!(err instanceof AuthError)) throw err;
                const query = new URLSearchParams({ error: err.type, callbackUrl });
                if (err instanceof CredentialsSignin) query.set("code", err.code);
                redirect(`/login?${query}`);
              }
            }}
            className="flex flex-col gap-4"
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                maxLength={LIMITS.email}
                required
                placeholder="you@example.com"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                maxLength={LIMITS.passwordMax}
                required
              />
            </div>
            {error ? <p className="text-destructive text-sm">{error}</p> : null}
            <Button type="submit">Sign in</Button>
            {signupsEnabled() ? (
              <p className="text-muted-foreground text-center text-xs">
                No account yet?{" "}
                <Link href="/signup" className="underline">
                  Create one
                </Link>
              </p>
            ) : null}
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
