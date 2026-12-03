import { safeLinkUrl } from "@openmonitor/validators";
import { GithubIcon } from "lucide-react";
import { publicApiOrigin } from "~/lib/runtime-env";
import { TimeZoneLabel } from "./time-zone-label";

const REPO_URL = process.env.NEXT_PUBLIC_REPO_URL ?? "https://github.com/imonirulislam/openmonitor";
const MARKETING_URL = process.env.NEXT_PUBLIC_MARKETING_URL ?? "https://openmonitor.app";

/**
 * One-line footer: page identity and zone on the left, links and attribution
 * on the right. Links render only when the page has them set; a
 * password-protected page has no feed, so no RSS link either.
 */
export function SiteFooter({
  title,
  host,
  contactUrl,
  homepageUrl,
  showAttribution = true,
  showFeed = true,
}: {
  title: string;
  host?: string;
  contactUrl?: string | null;
  homepageUrl?: string | null;
  showAttribution?: boolean;
  showFeed?: boolean;
}) {
  // The feed route resolves the same way /v1/status does, so handing it this
  // page's host gets the right feed without adding a field to the payload.
  const apiOrigin = publicApiOrigin();
  const feedUrl = apiOrigin
    ? `${apiOrigin}/v1/feed.xml${host ? `?host=${encodeURIComponent(host)}` : ""}`
    : null;

  const contactHref = safeLinkUrl(contactUrl);
  const homepageHref = safeLinkUrl(homepageUrl);

  const links = [
    contactHref ? { label: "Contact", href: contactHref } : null,
    homepageHref ? { label: "Homepage", href: homepageHref } : null,
    showFeed && feedUrl ? { label: "RSS", href: feedUrl } : null,
  ].filter((l): l is { label: string; href: string } => l !== null);

  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex min-h-12 w-full max-w-3xl flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 text-muted-foreground text-xs">
        <span className="font-mono">
          {title} · <TimeZoneLabel />
        </span>
        <span className="flex items-center gap-1.5">
          {links.map((link) => (
            <span key={link.label} className="flex items-center gap-1.5">
              <a
                href={link.href}
                className="transition-colors hover:text-foreground"
                {...(link.label === "RSS" ? {} : { rel: "noopener noreferrer nofollow ugc" })}
              >
                {link.label}
              </a>
              <span aria-hidden>·</span>
            </span>
          ))}
          <a
            href={REPO_URL}
            rel="noreferrer"
            target="_blank"
            aria-label="OpenMonitor on GitHub"
            className="transition-colors hover:text-foreground"
          >
            <GithubIcon className="size-3.5" />
          </a>
          {showAttribution ? (
            <>
              <span aria-hidden>·</span>
              <a
                href={MARKETING_URL}
                rel="noreferrer"
                target="_blank"
                className="transition-colors hover:text-foreground"
              >
                Monitored by OpenMonitor
              </a>
            </>
          ) : null}
        </span>
      </div>
    </footer>
  );
}
