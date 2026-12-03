"use client";

import type { MonitorHistory } from "@openmonitor/api-client";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";

/** Which status page the refetch should resolve. The host and unlock token stay server-side. */
export type HistoryScope = {
  workspace?: string;
  page?: string;
};

/** Null while the batch is in flight; undefined outside a provider. */
const HistoriesContext = createContext<Map<string, MonitorHistory> | null | undefined>(undefined);

function browserTz(): string | undefined {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

// Same origin: the API is not reachable from every visitor's browser, and the unlock cookie is httpOnly.
async function fetchHistories(
  slugs: string[],
  tz: string,
  scope: HistoryScope,
): Promise<MonitorHistory[]> {
  const params = new URLSearchParams({ slugs: slugs.join(","), tz });
  if (scope.workspace) params.set("workspace", scope.workspace);
  if (scope.page) params.set("page", scope.page);
  const res = await fetch(`/api/history?${params.toString()}`, {
    headers: { accept: "application/json" },
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`history ${res.status}`);
  return ((await res.json()) as { monitors: MonitorHistory[] }).monitors;
}

/**
 * Refetches every monitor's history in the browser's timezone with one
 * request, for pages that list more than one.
 */
export function LocalTzHistories({
  slugs,
  serverTz,
  scope,
  children,
}: {
  slugs: string[];
  serverTz: string;
  scope?: HistoryScope;
  children: ReactNode;
}) {
  const [histories, setHistories] = useState<Map<string, MonitorHistory> | null>(null);
  // Props from a server component are new objects on every render; key the
  // effect on their contents instead.
  const key = slugs.join(",");
  const workspace = scope?.workspace;
  const page = scope?.page;

  useEffect(() => {
    const tz = browserTz();
    if (!tz || tz === serverTz || key === "") return;
    let cancelled = false;
    fetchHistories(key.split(","), tz, { workspace, page })
      .then((list) => {
        if (!cancelled) setHistories(new Map(list.map((h) => [h.monitor.slug, h])));
      })
      .catch((err) => console.error("history refetch failed:", err));
    return () => {
      cancelled = true;
    };
  }, [key, workspace, page, serverTz]);

  return <HistoriesContext.Provider value={histories}>{children}</HistoriesContext.Provider>;
}

/**
 * Returns a MonitorHistory bucketed in the browser's IANA timezone.
 *
 * Under a `LocalTzHistories` provider this reads the shared batch; on its own
 * it refetches the single monitor. Either way the SSR-fetched (UTC) history
 * renders until the swap, and no request happens if the TZ already matches.
 */
export function useLocalTzHistory(
  slug: string,
  initial: MonitorHistory,
  scope?: HistoryScope,
): MonitorHistory {
  const shared = useContext(HistoriesContext);
  const managed = shared !== undefined;
  const [own, setOwn] = useState(initial);
  const workspace = scope?.workspace;
  const page = scope?.page;

  useEffect(() => {
    if (managed) return;
    const tz = browserTz();
    if (!tz || tz === initial.tz) return;
    let cancelled = false;
    fetchHistories([slug], tz, { workspace, page })
      .then(([h]) => {
        if (!cancelled && h) setOwn(h);
      })
      .catch((err) => console.error("history refetch failed:", err));
    return () => {
      cancelled = true;
    };
  }, [managed, slug, initial.tz, workspace, page]);

  return useMemo(
    () => (managed ? (shared?.get(slug) ?? initial) : own),
    [managed, shared, slug, initial, own],
  );
}
