import { MonitorsPageView } from "~/components/monitors-page-view";
import { pathSlug, requestHost } from "~/lib/request-host";

export const revalidate = 30;

export default async function ScopedMonitorsPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const page = pathSlug((await params).slug);
  return (
    <MonitorsPageView
      page={page}
      host={await requestHost()}
      monitorHref={(monitorSlug) => `/${page}/monitors/${monitorSlug}`}
    />
  );
}
