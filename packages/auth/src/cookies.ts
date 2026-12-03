import type { NextAuthConfig } from "next-auth";

type Env = Record<string, string | undefined>;

/**
 * Whether cookies get the Secure flag and the `__Host-` names.
 *
 * Never from NODE_ENV: compose runs a production build over http://localhost,
 * where a Secure cookie is dropped and nobody could sign in.
 */
export function secureCookies(env: Env = process.env): boolean {
  const url = env.AUTH_URL ?? env.NEXTAUTH_URL;
  if (url) return url.trim().toLowerCase().startsWith("https://");
  return env.VERCEL === "1";
}

const SESSION_COOKIE = "authjs.session-token";

/** Every name a session cookie has had, with Auth.js's `.0`-`.N` chunks, so all of them can be cleared. */
export const SESSION_COOKIE_PATTERN = /^(?:__Secure-|__Host-)?authjs\.session-token(?:\.\d+)?$/;

/**
 * `__Host-` rather than Auth.js's `__Secure-`: tenant status pages are sibling
 * subdomains, and a `__Secure-` cookie can be set from one with `Domain=`.
 * Over http the Auth.js defaults stand. The CSRF cookie is `__Host-` already.
 */
export function cookieConfig(
  secure: boolean,
): Pick<NextAuthConfig, "useSecureCookies" | "cookies"> {
  if (!secure) return {};
  const options = { httpOnly: true, sameSite: "lax", path: "/", secure: true } as const;
  return {
    useSecureCookies: true,
    cookies: {
      sessionToken: { name: `__Host-${SESSION_COOKIE}`, options },
      callbackUrl: { name: "__Host-authjs.callback-url", options },
    },
  };
}
