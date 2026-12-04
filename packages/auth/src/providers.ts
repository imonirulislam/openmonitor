import { and, asc, db, eq, hitRateLimit, schema } from "@openmonitor/db";
import { email, loginPassword } from "@openmonitor/validators";
import { cookies } from "next/headers";
import { CredentialsSignin } from "next-auth";
import type { Provider } from "next-auth/providers";
import Credentials from "next-auth/providers/credentials";
import { z } from "zod";
import { secureCookies } from "./cookies";
import {
  cookieValue,
  DEVICE_MAX_AGE_SECONDS,
  deviceCookieName,
  issueDeviceToken,
  readDeviceToken,
  trustedDevice,
} from "./device";
import { hashPassword, needsRehash, verifyPassword } from "./password";

const credentialsSchema = z.object({
  email: email(),
  password: loginPassword(),
});

const LOGIN_PER_EMAIL_AND_IP = { limit: 10, windowSeconds: 15 * 60 };
// Anyone can fill this for a victim's email, so a browser that signed in before skips it.
const LOGIN_PER_EMAIL = { limit: 100, windowSeconds: 60 * 60 };
const LOGIN_PER_DEVICE = { limit: 10, windowSeconds: 15 * 60 };

class RateLimitedSignin extends CredentialsSignin {
  override code = "rate_limited";
}

const IP_MAX_LENGTH = 64;
const IP_SHAPE = /^[0-9a-fA-F:.]+$/;

function cleanIp(value: string | null | undefined): string | null {
  const candidate = value?.trim();
  if (!candidate || candidate.length > IP_MAX_LENGTH || !IP_SHAPE.test(candidate)) return null;
  return candidate.toLowerCase();
}

/**
 * The visitor's address, for rate-limit bucket keys only.
 *
 * Trusted-proxy assumption: the app is reachable only through the deploy
 * target's edge. One header is believed per target, chosen by the platform's
 * own env marker and never by which header happens to be present: only Vercel
 * overwrites `x-vercel-forwarded-for` and only Fly overwrites `fly-client-ip`,
 * so anywhere else a client can send either. Caddy (deploy/vm) and the k8s
 * ingress append the peer address to `x-forwarded-for`, so only its last hop is
 * believed; the leftmost entries are client-supplied and never read.
 *
 * Served with no proxy in front, `x-forwarded-for` is forgeable and the per-IP
 * buckets can be dodged; the per-email ceiling still applies.
 */
export function clientIpFromHeaders(headers: Headers): string {
  if (process.env.VERCEL) {
    return cleanIp(headers.get("x-vercel-forwarded-for")?.split(",")[0]) ?? "unknown";
  }
  if (process.env.FLY_APP_NAME) {
    return cleanIp(headers.get("fly-client-ip")) ?? "unknown";
  }
  const hops = headers.get("x-forwarded-for")?.split(",") ?? [];
  return cleanIp(hops[hops.length - 1]) ?? "unknown";
}

function authSecret(): string | undefined {
  return process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
}

async function rememberDevice(userId: string, secret: string): Promise<void> {
  const secure = secureCookies();
  try {
    (await cookies()).set(deviceCookieName(secure), issueDeviceToken(userId, secret), {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure,
      maxAge: DEVICE_MAX_AGE_SECONDS,
    });
  } catch {
    // No cookie jar outside a request; without the cookie the per-email ceiling still applies.
  }
}

/**
 * Credentials (email + password) provider — primary auth method for v1.
 * SSO providers (Google, JumpCloud OIDC, …) are added by appending entries
 * to the `providers` array. Each one uses the same Drizzle adapter, so
 * users authenticated via SSO get rows in the `accounts` table automatically.
 */
export function buildProviders(): Provider[] {
  const providers: Provider[] = [
    Credentials({
      name: "Email and password",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      authorize: async (raw, request) => {
        const parsed = credentialsSchema.safeParse(raw);
        if (!parsed.success) return null;

        const { email, password } = parsed.data;

        const ip = clientIpFromHeaders(request.headers);
        const pair = await hitRateLimit(
          `login:${email}:${ip}`,
          LOGIN_PER_EMAIL_AND_IP.limit,
          LOGIN_PER_EMAIL_AND_IP.windowSeconds,
        );
        // Before the per-email hit: one address must not be able to fill the email's bucket alone.
        if (!pair.allowed) throw new RateLimitedSignin();

        const [user] = await db()
          .select()
          .from(schema.users)
          .where(eq(schema.users.email, email))
          .limit(1);

        const secret = authSecret();
        const device = secret
          ? trustedDevice(
              readDeviceToken(
                cookieValue(request.headers.get("cookie"), deviceCookieName(secureCookies())),
                secret,
              ),
              user,
            )
          : null;
        const bucket = device
          ? await hitRateLimit(
              `login-device:${device.id}`,
              LOGIN_PER_DEVICE.limit,
              LOGIN_PER_DEVICE.windowSeconds,
            )
          : await hitRateLimit(
              `login:${email}`,
              LOGIN_PER_EMAIL.limit,
              LOGIN_PER_EMAIL.windowSeconds,
            );
        if (!bucket.allowed) throw new RateLimitedSignin();

        if (!user || !user.passwordHash || !user.isActive) return null;
        const ok = await verifyPassword(user.passwordHash, password);
        if (!ok) return null;

        // Load the user's first workspace + role from workspace_members. If
        // they have no membership yet, sign-in fails — admins must invite
        // them into a workspace first.
        const [membership] = await db()
          .select({
            workspaceId: schema.workspaceMembers.workspaceId,
            role: schema.workspaceMembers.role,
          })
          .from(schema.workspaceMembers)
          .where(eq(schema.workspaceMembers.userId, user.id))
          .orderBy(asc(schema.workspaceMembers.createdAt))
          .limit(1);

        if (!membership) return null;

        // Best-effort lastLoginAt update; failure shouldn't block login.
        try {
          await db()
            .update(schema.users)
            .set({ lastLoginAt: new Date() })
            .where(eq(schema.users.id, user.id));
        } catch {}

        if (needsRehash(user.passwordHash)) {
          try {
            await db()
              .update(schema.users)
              .set({ passwordHash: await hashPassword(password) })
              // Matching the old hash keeps this from undoing a password change made meanwhile.
              .where(
                and(eq(schema.users.id, user.id), eq(schema.users.passwordHash, user.passwordHash)),
              );
          } catch {}
        }

        if (secret) await rememberDevice(user.id, secret);

        return {
          id: user.id,
          email: user.email,
          name: user.name ?? undefined,
          image: user.image ?? undefined,
          role: membership.role,
          workspaceId: membership.workspaceId,
        };
      },
    }),

    // ---- SSO providers — uncomment + configure to enable ----
    //
    // Google:
    //   import Google from "next-auth/providers/google";
    //   Google({
    //     clientId: process.env.AUTH_GOOGLE_ID!,
    //     clientSecret: process.env.AUTH_GOOGLE_SECRET!,
    //     allowDangerousEmailAccountLinking: true, // link to existing user by email
    //   }),
    //
    // JumpCloud (generic OIDC):
    //   {
    //     id: "jumpcloud",
    //     name: "JumpCloud",
    //     type: "oidc",
    //     issuer: process.env.AUTH_JUMPCLOUD_ISSUER!,
    //     clientId: process.env.AUTH_JUMPCLOUD_ID!,
    //     clientSecret: process.env.AUTH_JUMPCLOUD_SECRET!,
    //     authorization: { params: { scope: "openid email profile" } },
    //   },
  ];

  return providers;
}
