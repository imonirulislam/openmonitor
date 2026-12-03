import { EventsPageView } from "~/components/events-page-view";
import { pathSlug, requestHost } from "~/lib/request-host";

export const revalidate = 30;

export default async function WorkspaceScopedEventsPage({
  params,
}: {
  params: Promise<{ slug: string; pageSlug: string }>;
}) {
  const p = await params;
  return (
    <EventsPageView
      workspace={pathSlug(p.slug)}
      page={pathSlug(p.pageSlug)}
      host={await requestHost()}
    />
  );
}
