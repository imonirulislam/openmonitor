import { SESSION_COOKIE_PATTERN } from "@openmonitor/auth/edge";
import { type NextRequest, NextResponse } from "next/server";
import { isWorkspaceCookie, sessionState } from "~/lib/workspace";

export const dynamic = "force-dynamic";

function to(location: string): NextResponse {
  // Relative on purpose: behind a proxy the request URL carries the internal host.
  return new NextResponse(null, {
    status: 307,
    headers: { location, "cache-control": "no-store" },
  });
}

export async function GET(req: NextRequest) {
  // A server action's redirect is fetched by the server, where Set-Cookie goes nowhere.
  // A non-RSC answer makes the router load this URL in the browser instead.
  if (req.headers.has("rsc")) {
    return new NextResponse(null, {
      status: 200,
      headers: { "content-type": "text/html", "cache-control": "no-store" },
    });
  }

  // A live session is left alone, so a cross-site link here can't sign anyone out.
  if ((await sessionState()).status === "live") return to("/");

  const res = to("/login?error=SessionExpired");
  for (const { name } of req.cookies.getAll()) {
    if (!isWorkspaceCookie(name) && !SESSION_COOKIE_PATTERN.test(name)) continue;
    // A prefixed name is only accepted with Secure and Path=/, even to remove it.
    res.cookies.set(name, "", {
      path: "/",
      maxAge: 0,
      httpOnly: true,
      sameSite: "lax",
      secure: name.startsWith("__"),
    });
  }
  return res;
}
