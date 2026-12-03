import { type NextRequest, NextResponse } from "next/server";
import { buildCsp, isHttpsRequest, newNonce } from "~/lib/csp";

export function middleware(req: NextRequest) {
  const nonce = newNonce();
  const csp = buildCsp({
    nonce,
    https: isHttpsRequest(req.nextUrl.protocol, req.headers.get("x-forwarded-proto")),
  });

  // Next reads the nonce for its own scripts from the request's CSP header.
  const headers = new Headers(req.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);

  const res = NextResponse.next({ request: { headers } });
  res.headers.set("content-security-policy", csp);
  return res;
}

export const config = {
  // Prefetches are not excluded: a document request could carry the prefetch header to skip the policy.
  matcher: [
    "/((?!_next/static/|_next/image$|favicon\\.ico$|icon\\.svg$|.*\\.(?:woff2?|ttf|otf)$).*)",
  ],
};
