import type { SlackMessage } from "./templates";

export type SlackSendResult =
  | { ok: true }
  | { ok: false; retryable: boolean; status: number; body: string };

const SEND_TIMEOUT_MS = 10_000;
const MAX_ERROR_BODY_CHARS = 500;

/**
 * Whether `value` is an incoming-webhook URL on Slack itself. Webhook URLs come
 * from tenant channel rows, and this process can reach things a tenant can't, so
 * anything else is never fetched.
 */
export function isSlackWebhookUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 512) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.hostname === "hooks.slack.com" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    (url.pathname.startsWith("/services/") || url.pathname.startsWith("/triggers/"))
  );
}

/** Throws on timeout and network failure; the caller decides whether to retry. */
export async function sendSlack(
  webhookUrl: string,
  message: SlackMessage,
  init: { signal?: AbortSignal } = {},
): Promise<SlackSendResult> {
  if (!isSlackWebhookUrl(webhookUrl)) {
    return { ok: false, retryable: false, status: 0, body: "not a Slack webhook URL" };
  }

  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(message),
    // Covers reading the body as well as the request.
    signal: init.signal ?? AbortSignal.timeout(SEND_TIMEOUT_MS),
    redirect: "error",
  });

  if (res.ok) return { ok: true };

  const body = (await res.text().catch(() => "")).slice(0, MAX_ERROR_BODY_CHARS);
  // Slack uses 5xx for transient and 429 for rate limit; 4xx (other) is config-broken.
  const retryable = res.status === 429 || res.status >= 500;
  return { ok: false, retryable, status: res.status, body };
}
