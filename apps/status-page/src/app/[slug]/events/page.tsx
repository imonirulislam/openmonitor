import { EventsPageView } from "~/components/events-page-view";
import { pathSlug, requestHost } from "~/lib/request-host";

export const revalidate = 30;

export default async function ScopedEventsPage({ params }: { params: Promise<{ slug: string }> }) {
  const page = pathSlug((await params).slug);
  return <EventsPageView page={page} host={await requestHost()} />;
}
