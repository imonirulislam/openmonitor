import type { EventType } from "@openmonitor/db";

type MrkdwnText = { type: "mrkdwn"; text: string; verbatim?: boolean };

export type SlackBlock =
  | { type: "header"; text: { type: "plain_text"; text: string } }
  | { type: "section"; text?: MrkdwnText; fields?: MrkdwnText[] }
  | { type: "divider" }
  | { type: "context"; elements: MrkdwnText[] };

export type SlackMessage = {
  text: string;
  blocks: SlackBlock[];
  attachments?: Array<{ color: string; blocks: SlackBlock[] }>;
};

export type MonitorDownPayload = {
  monitor: { id: string; slug: string; name: string; url: string };
  region: string;
  error: string | null;
  statusCode: number | null;
  checkedAt: string;
  /**
   * Where it's failing and, when the evidence is clear, why. Added by the
   * notifier at send time; absent when probe history is unavailable, in which
   * case the alert renders exactly as it did before.
   */
  triage?: { spread: string; cause: string | null; evidence: string[] } | null;
};

export type MonitorRecoveredPayload = {
  monitor: { id: string; slug: string; name: string; url: string };
  region: string;
  downForMs: number | null;
  /** "down" or "degraded" — what the monitor recovered from. Older payloads omit this. */
  fromStatus?: "down" | "degraded";
  checkedAt: string;
};

export type MonitorDegradedPayload = {
  monitor: { id: string; slug: string; name: string; url: string };
  region: string;
  latencyMs: number | null;
  /** Threshold the latency exceeded; null when degraded for non-latency reasons. */
  degradedAfterMs: number | null;
  checkedAt: string;
  /**
   * How this reading compares to the monitor's usual for this hour of the
   * week. Added by the notifier; absent when there isn't enough history.
   */
  baseline?: { unusual: boolean; text: string } | null;
};

export type LocationSilencePayload = {
  location: { id: string; name: string; region: string };
  /** Monitors this location was probing, used for channel routing. */
  monitorIds: string[];
  monitorNames: string[];
  lastSeenAt: string | null;
  silentForMs: number | null;
};

export type IncidentPayload = {
  incident: {
    id: string;
    title: string;
    status: "investigating" | "identified" | "monitoring" | "resolved";
    severity: "minor" | "major" | "critical";
  };
  monitorNames: string[];
  message?: string;
  url?: string;
};

export type MaintenancePayload = {
  maintenance: { id: string; title: string; description: string | null };
  monitorNames: string[];
  startsAt: string;
  endsAt: string;
  url?: string;
};

const SEVERITY_COLOR: Record<string, string> = {
  minor: "#facc15",
  major: "#fb923c",
  critical: "#ef4444",
};

const STATUS_EMOJI: Record<string, string> = {
  investigating: ":mag:",
  identified: ":pushpin:",
  monitoring: ":eyes:",
  resolved: ":white_check_mark:",
};

export type DriftDigestPayload = {
  windowDays: number;
  agoDays: number;
  monitors: { id: string; name: string; recentP95: number; earlierP95: number; pct: number }[];
};

// Slack rejects the whole message when a block runs over, and a rejected alert
// is dropped for good, so every value is cut to fit before it is sent.
const MAX = { header: 150, section: 3000, field: 2000 } as const;
const MAX_LISTED = 20;

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

function asText(value: unknown): string {
  if (typeof value === "string") return value;
  return value === null || value === undefined ? "" : String(value);
}

/**
 * Escape text for a mrkdwn field. `&`, `<` and `>` are the whole control
 * surface: without them `<!channel>`, `<@U123>` and `<https://evil|label>`
 * are just characters. Applied at render time only; stored text is untouched.
 */
export function escapeMrkdwn(value: unknown): string {
  return asText(value).replace(/[&<>]/g, (ch) => ENTITIES[ch] ?? ch);
}

/**
 * Escaped, and at most `max` characters once escaped. The cut is made on the
 * raw value one character at a time, so it never lands inside an entity.
 */
export function clipMrkdwn(value: unknown, max: number): string {
  const escaped = escapeMrkdwn(value);
  if (escaped.length <= max) return escaped;
  let out = "";
  for (const ch of asText(value)) {
    const piece = ENTITIES[ch] ?? ch;
    if (out.length + piece.length > max - 1) break;
    out += piece;
  }
  return `${out}…`;
}

/**
 * `<url|label>` for an http(s) URL, or null for anything else (heartbeats
 * carry an empty URL; TCP and DNS monitors have none). `|`, `<` and `>` are
 * percent-encoded so the URL cannot close the link or forge its label.
 */
export function slackLink(url: unknown, label?: string): string | null {
  const raw = asText(url).trim();
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a URL with one is not a link
  if (raw === "" || raw.length > 1500 || /[\s\u0000-\u001f\u007f]/.test(raw)) return null; // oxlint-disable-line no-control-regex
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const target = raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "%3C")
    .replace(/>/g, "%3E")
    .replace(/\|/g, "%7C");
  // `&` grows fivefold when escaped, so the raw cap above does not bound this.
  if (target.length > MAX.field - 200) return null;
  return label ? `<${target}|${clipMrkdwn(label, 200)}>` : `<${target}>`;
}

/** The monitor's target as a link when it is one, as plain text when it isn't. */
function target(url: unknown): string {
  return slackLink(url) ?? (asText(url).trim() ? clipMrkdwn(asText(url).trim(), 300) : "—");
}

// plain_text is not parsed as mrkdwn, so headers take the raw value.
function plain(value: unknown, max: number): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes
  const chars = Array.from(asText(value).replace(/[\u0000-\u001f\u007f]+/g, " ")); // oxlint-disable-line no-control-regex
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
}

function header(text: string): SlackBlock {
  return { type: "header", text: { type: "plain_text", text: plain(text, MAX.header) } };
}

function field(label: string, value: string): MrkdwnText {
  return mrkdwn(`*${label}*\n${value}`);
}

// verbatim stops Slack turning bare `@here` or `#channel` in a name or a probe error into a mention.
function mrkdwn(text: string): MrkdwnText {
  return { type: "mrkdwn", text, verbatim: true };
}

// Text an editor typed on purpose keeps Slack's auto-linking of bare URLs.
function prose(text: string): MrkdwnText {
  return { type: "mrkdwn", text };
}

// Inside a code span a backtick ends it and a newline breaks it.
function code(value: unknown, max: number): string {
  return `\`${clipMrkdwn(asText(value).replace(/`/g, "'").replace(/\s+/g, " "), max)}\``;
}

function nameList(names: unknown, empty: string): string {
  const list = Array.isArray(names) ? names : [];
  if (list.length === 0) return empty;
  const shown = list.slice(0, MAX_LISTED).map((n) => clipMrkdwn(n, 80));
  const more = list.length - shown.length;
  return more > 0 ? `${shown.join(", ")} +${more} more` : shown.join(", ");
}

export function renderSlackMessage(
  type: EventType,
  payload: Record<string, unknown>,
): SlackMessage {
  switch (type) {
    case "monitor.down":
      return monitorDown(payload as unknown as MonitorDownPayload);
    case "monitor.degraded":
      return monitorDegraded(payload as unknown as MonitorDegradedPayload);
    case "monitor.recovered":
      return monitorRecovered(payload as unknown as MonitorRecoveredPayload);
    case "incident.created":
    case "incident.updated":
    case "incident.resolved":
      return incidentMessage(type, payload as unknown as IncidentPayload);
    case "digest.drift":
      return driftDigest(payload as unknown as DriftDigestPayload);
    case "location.silent":
      return locationSilent(payload as unknown as LocationSilencePayload);
    case "location.recovered":
      return locationRecovered(payload as unknown as LocationSilencePayload);
    case "maintenance.scheduled":
    case "maintenance.started":
    case "maintenance.ended":
      return maintenanceMessage(type, payload as unknown as MaintenancePayload);
    default: {
      const exhaustive: never = type;
      throw new Error(`Unhandled event type: ${exhaustive as string}`);
    }
  }
}

function monitorDown(p: MonitorDownPayload): SlackMessage {
  const verdict = p.triage ? [p.triage.spread, p.triage.cause].filter(Boolean).join(" ") : "";
  const evidence = p.triage ? (p.triage.evidence ?? []).filter(Boolean).join("  ·  ") : "";
  return {
    text: `:rotating_light: ${clipMrkdwn(p.monitor.name, 300)} is DOWN`,
    blocks: [],
    attachments: [
      {
        color: "#ef4444",
        blocks: [
          header(`:rotating_light: ${plain(p.monitor.name, 120)} is DOWN`),
          {
            type: "section",
            fields: [
              field("Service", clipMrkdwn(p.monitor.name, 300)),
              field("URL", target(p.monitor.url)),
              field("Region", clipMrkdwn(p.region, 100)),
              field("Status code", p.statusCode == null ? "—" : clipMrkdwn(p.statusCode, 16)),
            ],
          },
          ...(p.error
            ? [{ type: "section" as const, text: mrkdwn(`*Error*\n${code(p.error, 500)}`) }]
            : []),
          // Reads before the raw fields do: what's failing and why, with the
          // evidence beside it so the claim can be checked at a glance.
          // Slack rejects a section with empty text, and the verdict is absent
          // when probe history is unavailable but a config change isn't.
          ...(verdict
            ? [{ type: "section" as const, text: mrkdwn(clipMrkdwn(verdict, 1000)) }]
            : []),
          ...(evidence
            ? [{ type: "context" as const, elements: [mrkdwn(clipMrkdwn(evidence, 1500))] }]
            : []),
          {
            type: "context",
            elements: [mrkdwn(`Detected at ${clipMrkdwn(p.checkedAt, 64)}`)],
          },
        ],
      },
    ],
  };
}

/**
 * The one message nobody is waiting for, so it leads with the number that
 * makes it worth reading and keeps to one line per monitor.
 */
function driftDigest(p: DriftDigestPayload): SlackMessage {
  const text = `:chart_with_upwards_trend: ${p.monitors.length} monitor${
    p.monitors.length === 1 ? " has" : "s have"
  } slowed down over the last month`;
  const lines: string[] = [];
  let used = 0;
  for (const m of p.monitors.slice(0, MAX_LISTED)) {
    const line = `• *${clipMrkdwn(m.name, 100)}* — p95 ${clipMrkdwn(m.earlierP95, 12)}ms → ${clipMrkdwn(m.recentP95, 12)}ms (+${clipMrkdwn(m.pct, 12)}%)`;
    if (used + line.length + 1 > MAX.section - 40) break;
    lines.push(line);
    used += line.length + 1;
  }
  if (p.monitors.length > lines.length) lines.push(`+${p.monitors.length - lines.length} more`);
  return {
    text,
    blocks: [],
    attachments: [
      {
        color: "#f59e0b",
        blocks: [
          header(text),
          { type: "section", text: mrkdwn(lines.join("\n")) },
          {
            type: "context",
            elements: [
              mrkdwn(
                `Last ${clipMrkdwn(p.windowDays, 8)} days vs the same window ${clipMrkdwn(p.agoDays, 8)} days earlier. Successful checks only.`,
              ),
            ],
          },
        ],
      },
    ],
  };
}

function monitorDegraded(p: MonitorDegradedPayload): SlackMessage {
  const threshold = p.degradedAfterMs != null ? `${clipMrkdwn(p.degradedAfterMs, 12)} ms` : "—";
  const observed = p.latencyMs != null ? `${clipMrkdwn(p.latencyMs, 12)} ms` : "—";
  return {
    text: `:warning: ${clipMrkdwn(p.monitor.name, 300)} performance degraded`,
    blocks: [],
    attachments: [
      {
        color: "#fb923c",
        blocks: [
          header(`:warning: ${plain(p.monitor.name, 110)} performance degraded`),
          {
            type: "section",
            fields: [
              field("Service", clipMrkdwn(p.monitor.name, 300)),
              field("URL", target(p.monitor.url)),
              field("Region", clipMrkdwn(p.region, 100)),
              field("Latency", `${observed} (threshold ${threshold})`),
            ],
          },
          // The threshold that fired this knows nothing about time of day, so
          // the band gets to contradict it — usually by saying it's fine.
          ...(p.baseline
            ? [
                {
                  type: "section" as const,
                  text: mrkdwn(
                    `${p.baseline.unusual ? ":chart_with_upwards_trend:" : ":white_check_mark:"} ${clipMrkdwn(p.baseline.text, 1000)}`,
                  ),
                },
              ]
            : []),
          {
            type: "context",
            elements: [mrkdwn(`Detected at ${clipMrkdwn(p.checkedAt, 64)}`)],
          },
        ],
      },
    ],
  };
}

function monitorRecovered(p: MonitorRecoveredPayload): SlackMessage {
  const wasDegraded = p.fromStatus === "degraded";
  const suffix = wasDegraded ? "performance restored" : "has recovered";
  const elapsedLabel = wasDegraded ? "Degraded for" : "Down for";
  const downFor =
    typeof p.downForMs === "number" && p.downForMs > 0 ? `${Math.round(p.downForMs / 1000)}s` : "—";
  return {
    text: `:white_check_mark: ${clipMrkdwn(p.monitor.name, 300)} ${suffix}`,
    blocks: [],
    attachments: [
      {
        color: "#22c55e",
        blocks: [
          header(`:white_check_mark: ${plain(p.monitor.name, 110)} ${suffix}`),
          {
            type: "section",
            fields: [
              field("Service", clipMrkdwn(p.monitor.name, 300)),
              field(elapsedLabel, downFor),
              field("Region", clipMrkdwn(p.region, 100)),
              field("Recovered at", clipMrkdwn(p.checkedAt, 64)),
            ],
          },
        ],
      },
    ],
  };
}

function incidentMessage(type: EventType, p: IncidentPayload): SlackMessage {
  const emoji = STATUS_EMOJI[p.incident.status] ?? ":bell:";
  const verb =
    type === "incident.created" ? "opened" : type === "incident.resolved" ? "resolved" : "updated";
  const fields: MrkdwnText[] = [
    field("Status", clipMrkdwn(p.incident.status, 40)),
    field("Severity", clipMrkdwn(p.incident.severity, 40)),
  ];
  if (Array.isArray(p.monitorNames) && p.monitorNames.length > 0) {
    fields.push(field("Affected", nameList(p.monitorNames, "none")));
  }
  const link = slackLink(p.url, "View incident");
  return {
    text: `${emoji} Incident ${verb}: ${clipMrkdwn(p.incident.title, 400)}`,
    blocks: [],
    attachments: [
      {
        color:
          type === "incident.resolved"
            ? "#22c55e"
            : (SEVERITY_COLOR[p.incident.severity] ?? "#64748b"),
        blocks: [
          header(`${emoji} Incident ${verb}: ${plain(p.incident.title, 110)}`),
          { type: "section", fields },
          ...(p.message
            ? [{ type: "section" as const, text: prose(clipMrkdwn(p.message, MAX.section - 100)) }]
            : []),
          ...(link ? [{ type: "context" as const, elements: [mrkdwn(link)] }] : []),
        ],
      },
    ],
  };
}

function maintenanceMessage(type: EventType, p: MaintenancePayload): SlackMessage {
  const verb =
    type === "maintenance.scheduled"
      ? "scheduled"
      : type === "maintenance.started"
        ? "started"
        : "ended";
  return {
    text: `:wrench: Maintenance ${verb}: ${clipMrkdwn(p.maintenance.title, 400)}`,
    blocks: [],
    attachments: [
      {
        color: "#3b82f6",
        blocks: [
          header(`:wrench: Maintenance ${verb}: ${plain(p.maintenance.title, 110)}`),
          {
            type: "section",
            fields: [
              field("Starts", clipMrkdwn(p.startsAt, 64)),
              field("Ends", clipMrkdwn(p.endsAt, 64)),
              ...(Array.isArray(p.monitorNames) && p.monitorNames.length > 0
                ? [field("Affected", nameList(p.monitorNames, "none"))]
                : []),
            ],
          },
          ...(p.maintenance.description
            ? [
                {
                  type: "section" as const,
                  text: prose(clipMrkdwn(p.maintenance.description, MAX.section - 100)),
                },
              ]
            : []),
        ],
      },
    ],
  };
}

/** Duration in ms as a compact human string. */
function elapsed(ms: number | null): string {
  if (typeof ms !== "number" || ms <= 0) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 === 0 ? `${h}h` : `${h}h ${m % 60}m`;
}

/**
 * A probe location stopped reporting. Deliberately amber rather than the red
 * used for monitor.down: the monitored service may be perfectly healthy — what
 * broke is our ability to observe it from this region.
 */
function locationSilent(p: LocationSilencePayload): SlackMessage {
  return {
    text: `:satellite_antenna: Probe location ${clipMrkdwn(p.location.name, 300)} stopped reporting`,
    blocks: [],
    attachments: [
      {
        color: "#f59e0b",
        blocks: [
          header(
            `:satellite_antenna: Probe location ${plain(p.location.name, 90)} stopped reporting`,
          ),
          {
            type: "section",
            fields: [
              field("Region", clipMrkdwn(p.location.region, 100)),
              field("Silent for", elapsed(p.silentForMs)),
              field("Last seen", p.lastSeenAt ? clipMrkdwn(p.lastSeenAt, 64) : "never"),
              field("Monitors affected", nameList(p.monitorNames, "none")),
            ],
          },
          {
            type: "section",
            text: mrkdwn(
              "Results from this region have stopped. Status shown for these monitors now reflects the remaining regions only.",
            ),
          },
        ],
      },
    ],
  };
}

function locationRecovered(p: LocationSilencePayload): SlackMessage {
  return {
    text: `:satellite_antenna: Probe location ${clipMrkdwn(p.location.name, 300)} is reporting again`,
    blocks: [],
    attachments: [
      {
        color: "#22c55e",
        blocks: [
          header(
            `:satellite_antenna: Probe location ${plain(p.location.name, 90)} is reporting again`,
          ),
          {
            type: "section",
            fields: [
              field("Region", clipMrkdwn(p.location.region, 100)),
              field("Was silent for", elapsed(p.silentForMs)),
            ],
          },
        ],
      },
    ],
  };
}
