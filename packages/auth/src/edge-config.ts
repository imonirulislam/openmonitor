import type { NextAuthConfig } from "next-auth";
// Importing JWT registers the next-auth/jwt subpath with TypeScript so the
// `declare module "next-auth/jwt"` augmentation below resolves the original
// module.
import type { JWT } from "next-auth/jwt";
import { cookieConfig, secureCookies } from "./cookies";

export { SESSION_COOKIE_PATTERN, secureCookies } from "./cookies";

export type UserRole = "admin" | "editor" | "viewer";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      email: string;
      name?: string | null;
      image?: string | null;
      /** Role in the user's CURRENT workspace. Source of truth lives in workspace_members. */
      role: UserRole;
      /** UUID of the workspace the user is currently acting in. */
      workspaceId: string;
    };
    /** Epoch ms of the sign-in this session descends from. Absent on tokens older than the claim. */
    authTime?: number;
  }
  interface User {
    role?: UserRole;
    workspaceId?: string;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    role?: UserRole;
    workspaceId?: string;
    authTime?: number;
  }
}
// Reference JWT so TS retains the import for the augmentation to attach to.
export type EdgeJWT = JWT;

/** Exact segments: a bare prefix would also open /loginfoo or /invitex. */
export function isPublicPath(path: string): boolean {
  return (
    path === "/login" ||
    path === "/session-expired" ||
    // /signup 404s itself when SIGNUPS_ENABLED is off.
    path === "/signup" ||
    path.startsWith("/invite/") ||
    path.startsWith("/api/auth/")
  );
}

/**
 * Edge-safe Auth.js config.
 *
 * Used by middleware. Contains NO providers (their `authorize` functions hit
 * the DB / node:crypto scrypt, both Node-only) and NO adapter. Middleware only needs the
 * `authorized` callback to redirect unauthenticated users.
 *
 * The full config in `./config` extends this with providers + adapter + a
 * `jwt` callback chain that loads the user's first workspace at sign-in.
 */
const DAY = 24 * 60 * 60;

export const edgeAuthConfig: NextAuthConfig = {
  session: { strategy: "jwt", maxAge: 7 * DAY, updateAge: DAY },
  ...cookieConfig(secureCookies()),
  providers: [],
  pages: {
    signIn: "/login",
  },
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        // Sign-in only. Revocation compares this, not `iat`, which moves on every session read.
        token.authTime = Date.now();
        token.role = (user as { role?: UserRole }).role ?? "viewer";
        token.workspaceId = (user as { workspaceId?: string }).workspaceId;
      }
      return token;
    },
    async session({ session, token }) {
      if (token.sub) session.user.id = token.sub;
      if (token.role) session.user.role = token.role;
      if (token.workspaceId) session.user.workspaceId = token.workspaceId;
      session.authTime = token.authTime;
      return session;
    },
    authorized({ auth, request }) {
      if (isPublicPath(request.nextUrl.pathname)) return true;
      return !!auth?.user;
    },
  },
};
