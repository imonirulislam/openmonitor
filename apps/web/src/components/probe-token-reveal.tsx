"use client";

import { Card } from "@openmonitor/ui";
import { CopyButton } from "~/components/copy-button";
import type { ProbeTokenState } from "~/lib/actions/probe-locations";

export function ProbeTokenReveal({ state }: { state: ProbeTokenState }) {
  if (!state) return null;
  if (!state.ok) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {state.error}
      </p>
    );
  }
  return (
    <Card className="border-primary/40 bg-primary/5 p-4" aria-live="polite">
      <h3 className="font-semibold text-sm">
        {state.rotated ? "New token generated" : "Location created"}
      </h3>
      <p className="mt-1 text-muted-foreground text-sm">
        Copy this now — only a hash is stored, so it can't be shown again. Set it as{" "}
        <code className="rounded bg-muted px-1 py-0.5 text-xs">PROBE_TOKEN</code> on that location's
        checker.
        {state.rotated ? " The previous token stopped working immediately." : null}
      </p>
      <div className="mt-3 flex items-center gap-2">
        <code className="flex-1 overflow-x-auto rounded bg-muted px-2 py-1.5 font-mono text-xs">
          {state.secret}
        </code>
        <CopyButton value={state.secret} />
      </div>
    </Card>
  );
}
