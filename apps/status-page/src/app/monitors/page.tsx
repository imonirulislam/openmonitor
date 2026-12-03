import { MonitorsPageView } from "~/components/monitors-page-view";
import { rootScope } from "~/lib/request-host";

export const revalidate = 30;

export default async function MonitorsPage() {
  const scope = await rootScope();
  return (
    <MonitorsPageView
      workspace={scope.workspace}
      page={scope.page}
      host={scope.host}
      monitorHref={(slug) => `/monitors/${slug}`}
    />
  );
}
