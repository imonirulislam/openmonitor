import { MonitorDetailPageView } from "~/components/monitor-detail-page-view";
import { pathSlug, requestHost } from "~/lib/request-host";

export const revalidate = 30;

export default async function ScopedMonitorDetailPage({
  params,
}: {
  params: Promise<{ slug: string; monitorSlug: string }>;
}) {
  const p = await params;
  const page = pathSlug(p.slug);
  return (
    <MonitorDetailPageView
      monitorSlug={pathSlug(p.monitorSlug)}
      page={page}
      host={await requestHost()}
      backHref={`/${page}/monitors`}
    />
  );
}
