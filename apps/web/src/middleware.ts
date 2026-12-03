import { edgeAuthConfig, isPublicPath } from "@openmonitor/auth/edge";
import { type NextMiddleware, type NextRequest, NextResponse } from "next/server";
import NextAuth, { type NextAuthResult } from "next-auth";
import { buildCsp, isHttpsRequest, newNonce } from "~/lib/csp";

// Middleware runs in the Edge runtime. We instantiate NextAuth here with the
// Edge-safe config (no providers, no adapter) so we don't pull in node:crypto
// or postgres.
//
// Annotated for the same reason as src/auth.ts — TS2742 under the hoisted
// node_modules layout.
const nextAuth = NextAuth(edgeAuthConfig);
const auth: NextAuthResult["auth"] = nextAuth.auth;

function withCsp(req: NextRequest, nonce: string, csp: string): NextResponse {
  // Next reads the nonce for its own scripts from the request's CSP header.
  const headers = new Headers(req.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);

  const res = NextResponse.next({ request: { headers } });
  res.headers.set("content-security-policy", csp);
  return res;
}

function newCsp(req: NextRequest) {
  const nonce = newNonce();
  // req.nextUrl already carries AUTH_URL's scheme when that is set.
  const csp = buildCsp({
    nonce,
    https: isHttpsRequest(req.nextUrl.protocol, req.headers.get("x-forwarded-proto")),
  });
  return { nonce, csp };
}

const authed = auth((req) => {
  const { nonce, csp } = newCsp(req);

  // next-auth discards the `authorized` result once a wrapper is passed, so the gate lives here.
  if (!req.auth?.user && !isPublicPath(req.nextUrl.pathname)) {
    const login = new URL("/login", req.nextUrl.origin);
    login.searchParams.set("callbackUrl", req.nextUrl.href);
    const redirect = NextResponse.redirect(login);
    redirect.headers.set("content-security-policy", csp);
    return redirect;
  }

  return withCsp(req, nonce, csp);
}) as unknown as NextMiddleware;

const middleware: NextMiddleware = (req, event) => {
  // Outside the auth wrapper: it re-issues the session cookie on every response,
  // which would race the route's own Set-Cookie that clears it.
  if (req.nextUrl.pathname === "/session-expired") {
    const { nonce, csp } = newCsp(req);
    return withCsp(req, nonce, csp);
  }
  return authed(req, event);
};

export default middleware;

// This matcher is the auth gate: no prefetch exclusions, a client can send those headers.
export const config = {
  matcher: ["/((?!api/auth/|_next/static/|_next/image$|favicon\\.ico$|icon\\.svg$).*)"],
};
