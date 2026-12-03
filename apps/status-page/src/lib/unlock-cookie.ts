import { headers } from "next/headers";

export async function isHttpsRequest(): Promise<boolean> {
  const proto = (await headers()).get("x-forwarded-proto");
  return proto?.split(",")[0]?.trim().toLowerCase() === "https";
}

/**
 * Cookie name used to store the unlock token for a specific (workspace, page,
 * host) combo. We key on all three so a visitor unlocking page A doesn't
 * accidentally also gain access to page B in the same browser.
 *
 * Callers pass a validated host and slugs, which is what bounds the length.
 * Over https the name carries `__Host-`, so a sibling tenant subdomain cannot
 * plant or overwrite it; browsers refuse that prefix on plain http.
 */
export async function unlockCookieName(params: {
  workspace?: string;
  page?: string;
  host?: string;
}): Promise<string> {
  const key = [params.host ?? "", params.workspace ?? "", params.page ?? ""]
    .join("|")
    .replace(/[^a-zA-Z0-9_-]/g, "_");
  return `${(await isHttpsRequest()) ? "__Host-" : ""}openmonitor_unlock_${key}`;
}
