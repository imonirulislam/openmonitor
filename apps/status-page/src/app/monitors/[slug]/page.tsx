import { MonitorDetailPageView } from "~/components/monitor-detail-page-view";
import { pathSlug, rootScope } from "~/lib/request-host";

export const revalidate = 30;

export default async function MonitorDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const monitorSlug = pathSlug((await params).slug);
  const scope = await rootScope();
  return (
    <MonitorDetailPageView
      monitorSlug={monitorSlug}
      workspace={scope.workspace}
      page={scope.page}
      host={scope.host}
      backHref="/monitors"
    />
  );
}
