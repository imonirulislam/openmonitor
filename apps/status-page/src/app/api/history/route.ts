import { NotFoundError, RequiresPasswordError } from "@openmonitor/api-client";
import { cookies } from "next/headers";
import { api } from "~/lib/api";
import { parseHistoryQuery } from "~/lib/history-query";
import { requestHost } from "~/lib/request-host";
import { unlockCookieName } from "~/lib/unlock-cookie";

export const dynamic = "force-dynamic";

const HEADERS = { "cache-control": "private, no-store" };

function json(body: unknown, status: number) {
  return Response.json(body, { status, headers: HEADERS });
}

/**
 * Day buckets in the visitor's timezone, for the browser refetch.
 *
 * Same-origin so the unlock token stays in its httpOnly cookie and the browser
 * needs no route to the API. The upstream is the configured API and one fixed
 * path; the host is the one this request arrived on, never a parameter.
 */
export async function GET(request: Request) {
  const query = parseHistoryQuery(new URL(request.url).searchParams);
  if (!query) return json({ error: "invalid query" }, 400);

  const host = await requestHost();
  const scope = { workspace: query.workspace, page: query.page, host };
  const unlock = (await cookies()).get(await unlockCookieName(scope))?.value;

  try {
    const monitors = await api().getMonitorHistories(query.slugs, {
      days: 90,
      tz: query.tz,
      ...scope,
      unlock,
    });
    return json({ monitors }, 200);
  } catch (err) {
    if (err instanceof RequiresPasswordError) return json({ error: "unlock required" }, 401);
    if (err instanceof NotFoundError) return json({ error: "not found" }, 404);
    console.error("history proxy failed:", err);
    return json({ error: "upstream error" }, 502);
  }
}
