import type { Metadata } from "next";
import { StatusPageView } from "~/components/status-page-view";
import { pageMetadata } from "~/lib/page-identity";
import { rootScope } from "~/lib/request-host";

export const revalidate = 30;

/**
 * Default landing page. Resolution order:
 *   1. If the inbound Host names a status page, render that page.
 *   2. Otherwise fall back to NEXT_PUBLIC_DEFAULT_WORKSPACE / NEXT_PUBLIC_DEFAULT_PAGE.
 */
export default async function HomePage() {
  const scope = await rootScope();
  return <StatusPageView workspace={scope.workspace} page={scope.page} host={scope.host} />;
}

export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata(await rootScope());
}
