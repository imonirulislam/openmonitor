import type { Metadata } from "next";
import { StatusPageView } from "~/components/status-page-view";
import { pageMetadata } from "~/lib/page-identity";
import { pathSlug, requestHost } from "~/lib/request-host";

export const revalidate = 30;

type Params = { params: Promise<{ slug: string }> };

/**
 * Single-segment public route — `/<page-slug>`. Slug-only lookup against the
 * API; resolver returns 404 only when no page (or more than one across
 * workspaces) matches the slug. Static routes (`/events`, `/monitors`,
 * `/unlock`) take precedence in Next routing, so they keep working.
 *
 * The directory is named `[slug]` (not `[pageSlug]`) so it can host the
 * two-segment `[slug]/[pageSlug]/page.tsx` underneath without Next's "two
 * different dynamic param names at the same level" rule kicking in.
 */
export default async function PageBySlug({ params }: Params) {
  const page = pathSlug((await params).slug);
  return <StatusPageView page={page} host={await requestHost()} />;
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const page = pathSlug((await params).slug);
  return pageMetadata({ page, host: await requestHost() });
}
