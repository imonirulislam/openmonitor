"use server";

import { withToastRedirect } from "@openmonitor/ui";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isOperator } from "~/lib/operator";
import { getCurrentWorkspace } from "~/lib/workspace";

const API_URL = process.env.API_URL ?? "http://localhost:5002";
const PROBE_API_KEY = process.env.PROBE_API_KEY ?? "";

/**
 * Trigger a manual retention sweep. The sweep covers every tenant, so it takes
 * an instance operator; a workspace role says nothing about the deployment.
 */
export async function runRetentionAction() {
  const ws = await getCurrentWorkspace();
  if (!isOperator(ws.email)) throw new Error("forbidden: instance operator required");

  const res = await fetch(`${API_URL}/v1/system/scheduler/run`, {
    method: "POST",
    headers: { authorization: `Bearer ${PROBE_API_KEY}` },
    cache: "no-store",
  });
  if (!res.ok) {
    redirect(withToastRedirect("/settings/system", `Sweep failed: ${res.status}`, "error"));
  }
  const body = (await res.json()) as { eventsDeleted?: number; error?: string };
  revalidatePath("/settings/system");
  if (body.error) {
    console.error("retention sweep failed:", body.error);
    redirect(
      withToastRedirect("/settings/system", "Sweep failed. See the API logs for details.", "error"),
    );
  }
  redirect(
    withToastRedirect(
      "/settings/system",
      `Sweep finished: deleted ${Number(body.eventsDeleted ?? 0)} events.`,
    ),
  );
}
