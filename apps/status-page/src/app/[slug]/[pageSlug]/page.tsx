import type { Metadata } from "next";
import { StatusPageView } from "~/components/status-page-view";
import { pageMetadata } from "~/lib/page-identity";
import { pathSlug, requestHost } from "~/lib/request-host";

export const revalidate = 30;

type Params = { params: Promise<{ slug: string; pageSlug: string }> };

/**
 * Two-segment public route — `/<workspace-slug>/<page-slug>`. The first
 * segment is named `slug` here (parent dir) but interpreted as a workspace
 * slug; the second is the page slug.
 *
 * The host goes along so the API can refuse the pair on another page's origin.
 */
export default async function WorkspaceStatusPage({ params }: Params) {
  const p = await params;
  return (
    <StatusPageView
      workspace={pathSlug(p.slug)}
      page={pathSlug(p.pageSlug)}
      host={await requestHost()}
    />
  );
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const p = await params;
  return pageMetadata({
    workspace: pathSlug(p.slug),
    page: pathSlug(p.pageSlug),
    host: await requestHost(),
  });
}
