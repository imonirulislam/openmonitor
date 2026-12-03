import { RequiresPasswordError } from "@openmonitor/api-client";
import { safeHttpUrl } from "@openmonitor/validators";
import type { Metadata } from "next";
import { api } from "./api";
import { type PageScope, requestHost } from "./request-host";

const FALLBACK = process.env.NEXT_PUBLIC_STATUS_TITLE ?? "OpenMonitor";

export type PageIdentity = {
  title: string;
  logoUrl?: string | null;
  showAttribution: boolean;
  /** False for a password-protected page: it has no feed to link to. */
  showFeed: boolean;
  host?: string;
  contactUrl?: string | null;
  homepageUrl?: string | null;
};

/**
 * The page the header and footer should name, resolved from the inbound host.
 *
 * Host-based only: the root layout has no route params, so a path-routed page
 * (status.example.com/acme) still shows the deployment title. Subdomains and
 * custom domains — what tenants actually get — resolve correctly.
 *
 * The same fetch runs in the page itself; Next's request cache de-dupes it.
 */
export async function pageIdentity(): Promise<PageIdentity> {
  const host = await requestHost();
  try {
    const summary = await api().getStatus({ host });
    return {
      title: summary.page.name || FALLBACK,
      logoUrl: summary.page.logoUrl,
      showAttribution: summary.page.showAttribution,
      showFeed: !summary.page.protected,
      host,
      contactUrl: summary.page.contactUrl,
      homepageUrl: summary.page.homepageUrl,
    };
  } catch (err) {
    // Password-protected, unreachable, or no page for this host. The chrome
    // still has to render.
    return {
      title: FALLBACK,
      host,
      showAttribution: true,
      showFeed: !(err instanceof RequiresPasswordError),
    };
  }
}

/**
 * Title and favicon for a page. Empty when the page is password-protected or
 * unreachable, so the layout defaults apply; the page handles the unlock redirect.
 *
 * The status fetch is the one the page itself does; Next's request cache
 * de-dupes it.
 */
export async function pageMetadata(scope: PageScope): Promise<Metadata> {
  try {
    const summary = await api().getStatus(scope);
    const icon = safeHttpUrl(summary.page.iconUrl);
    return { title: summary.page.name, icons: icon ? { icon } : undefined };
  } catch {
    return {};
  }
}
