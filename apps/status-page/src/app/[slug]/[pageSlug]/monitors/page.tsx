import { MonitorsPageView } from "~/components/monitors-page-view";
import { pathSlug, requestHost } from "~/lib/request-host";

export const revalidate = 30;

export default async function WorkspaceScopedMonitorsPage({
  params,
}: {
  params: Promise<{ slug: string; pageSlug: string }>;
}) {
  const p = await params;
  const workspace = pathSlug(p.slug);
  const page = pathSlug(p.pageSlug);
  return (
    <MonitorsPageView
      workspace={workspace}
      page={page}
      host={await requestHost()}
      monitorHref={(monitorSlug) => `/${workspace}/${page}/monitors/${monitorSlug}`}
    />
  );
}
