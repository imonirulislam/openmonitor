import { NotFoundError } from "@openmonitor/api-client";
import { hostWithPort, legacySlug } from "@openmonitor/validators";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { api } from "./api";

export type PageScope = { workspace?: string; page?: string; host?: string };

/**
 * The host this request was made to, which is what picks the tenant.
 *
 * X-Forwarded-Host counts only where a proxy is known to overwrite it; anywhere
 * else it is the visitor's own input and would let them choose the tenant.
 */
export const requestHost = cache(async (): Promise<string | undefined> => {
  const h = await headers();
  const trustProxy = Boolean(process.env.VERCEL) || process.env.TRUST_PROXY === "true";
  const forwarded = trustProxy ? h.get("x-forwarded-host")?.split(",")[0]?.trim() : undefined;
  const raw = forwarded || h.get("host");
  const parsed = hostWithPort().safeParse(raw ?? "");
  return parsed.success ? parsed.data : undefined;
});

export function slugOrUndefined(value: unknown): string | undefined {
  const parsed = legacySlug().safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** A slug from the URL path; anything else is not a page we could have served. */
export function pathSlug(value: string): string {
  return slugOrUndefined(value) ?? notFound();
}

/**
 * Scope for the routes that name no page (`/`, `/events`, `/monitors`).
 *
 * The API 404s slugs that disagree with the page a host names, so the
 * single-tenant defaults are sent only when they resolve for this host.
 */
export const rootScope = cache(async (): Promise<PageScope> => {
  const host = await requestHost();
  const workspace = slugOrUndefined(process.env.NEXT_PUBLIC_DEFAULT_WORKSPACE);
  const page = slugOrUndefined(process.env.NEXT_PUBLIC_DEFAULT_PAGE);
  if (!workspace && !page) return { host };
  try {
    await api().getStatus({ workspace, page, host });
  } catch (err) {
    if (err instanceof NotFoundError) return { host };
  }
  return { workspace, page, host };
});
