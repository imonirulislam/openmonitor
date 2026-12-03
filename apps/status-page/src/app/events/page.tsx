import { EventsPageView } from "~/components/events-page-view";
import { rootScope } from "~/lib/request-host";

export const revalidate = 30;

export default async function EventsPage() {
  const scope = await rootScope();
  return <EventsPageView workspace={scope.workspace} page={scope.page} host={scope.host} />;
}
