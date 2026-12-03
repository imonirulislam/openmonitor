import { MonitorDetailPageView } from "~/components/monitor-detail-page-view";
import { pathSlug, requestHost } from "~/lib/request-host";

export const revalidate = 30;

export default async function WorkspaceScopedMonitorDetailPage({
  params,
}: {
  params: Promise<{ slug: string; pageSlug: string; monitorSlug: string }>;
}) {
  const p = await params;
  const workspace = pathSlug(p.slug);
  const page = pathSlug(p.pageSlug);
  return (
    <MonitorDetailPageView
      monitorSlug={pathSlug(p.monitorSlug)}
      workspace={workspace}
      page={page}
      host={await requestHost()}
      backHref={`/${workspace}/${page}/monitors`}
    />
  );
}
