import { z } from "zod";

export const LIMITS = {
  name: 200,
  probeLocationName: 100,
  region: 50,
  provider: 50,
  title: 300,
  description: 2000,
  longText: 5000,
  url: 2048,
  slugLegacy: 80,
  dnsLabel: 63,
  hostname: 253,
  hostWithPort: 259,
  email: 320,
  passwordMin: 8,
  passwordMax: 200,
  pagePasswordMin: 8,
  customCss: 20000,
  cssColor: 64,
  slackWebhookUrl: 512,
  recurrenceRule: 200,
  searchQuery: 100,
  headerCount: 20,
  headerName: 128,
  headerValue: 8192,
  requestBody: 65536,
  hostPort: 261,
  assertionCount: 20,
  assertionKey: 128,
  assertionPath: 256,
  assertionTarget: 1024,
  probeLocationIds: 50,
  channelIds: 50,
  monitorIds: 1000,
  treeGroups: 50,
  treeListItems: 200,
  treeComponents: 300,
  clientId: 64,
  incidentUpdatesPerIncident: 200,
} as const;

const TAB = 0x09;
const LF = 0x0a;
const CR = 0x0d;

function isLineBreakOrControl(c: number): boolean {
  return c < 0x20 || c === 0x7f || c === 0x85 || c === 0x2028 || c === 0x2029;
}

function hasControlChar(s: string, allowTab = false): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (isLineBreakOrControl(c) && !(allowTab && c === TAB)) return true;
  }
  return false;
}

/** Trimmed input, or null when it holds a control character or line break. */
export function cleanSingleLine(s: string): string | null {
  const trimmed = s.trim();
  return hasControlChar(trimmed) ? null : trimmed;
}

function isDroppedFromMultiLine(s: string, i: number): boolean {
  const c = s.charCodeAt(i);
  if (c < 0x20) return c !== TAB && c !== LF && c !== CR;
  if (c === 0x7f || c === 0xfffe || c === 0xffff) return true;
  if (c >= 0xd800 && c <= 0xdbff) {
    const next = s.charCodeAt(i + 1);
    return !(next >= 0xdc00 && next <= 0xdfff);
  }
  if (c >= 0xdc00 && c <= 0xdfff) {
    const prev = i > 0 ? s.charCodeAt(i - 1) : 0;
    return !(prev >= 0xd800 && prev <= 0xdbff);
  }
  return false;
}

/** Drops what Postgres text or a JSON round-trip chokes on; keeps tabs and newlines. */
export function cleanMultiLine(s: string): string {
  let out = "";
  let runStart = 0;
  for (let i = 0; i < s.length; i++) {
    if (!isDroppedFromMultiLine(s, i)) continue;
    out += s.slice(runStart, i);
    runStart = i + 1;
  }
  return (runStart === 0 ? s : out + s.slice(runStart)).trim();
}

const NO_CONTROL_MESSAGE = "Must be a single line without control characters";

export function name(max: number = LIMITS.name) {
  return z
    .string()
    .trim()
    .min(1, "Required")
    .max(max)
    .refine((v) => !hasControlChar(v), NO_CONTROL_MESSAGE);
}

export function title() {
  return name(LIMITS.title);
}

export function longText(max: number = LIMITS.longText) {
  return z.string().transform(cleanMultiLine).pipe(z.string().min(1, "Required").max(max));
}

/** Accepts a missing form field; an empty or whitespace-only value becomes null. */
export function optionalText(max: number) {
  return z
    .string()
    .nullish()
    .transform((v) => cleanMultiLine(v ?? ""))
    .pipe(z.string().max(max))
    .transform((v) => (v === "" ? null : v));
}

export const searchQuery = z.preprocess(
  (v) => v ?? "",
  z
    .string()
    .trim()
    .max(LIMITS.searchQuery)
    .refine((v) => !hasControlChar(v), NO_CONTROL_MESSAGE),
);

export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, "\\$&");
}

function blankToUndefined(v: unknown): unknown {
  return v === null || v === "" ? undefined : v;
}

/** Spread into a z.object(); a missing, null or empty param takes the default. */
export const pagination = {
  offset: z.preprocess(blankToUndefined, z.coerce.number().int().min(0).default(0)),
  limit: z.preprocess(
    blankToUndefined,
    z.coerce
      .number()
      .int()
      .default(25)
      .transform((n) => Math.min(50, Math.max(1, n))),
  ),
};

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export const uuid = z.string().uuid();

/** Lower-cased and de-duplicated before the length check, so repeats never count. */
export function uuidList(max: number = LIMITS.monitorIds) {
  return z
    .array(uuid)
    .transform((ids) => [...new Set(ids.map((id) => id.toLowerCase()))])
    .pipe(z.array(z.string()).max(max));
}

export function email() {
  return z.string().trim().toLowerCase().max(LIMITS.email).email();
}

export function password() {
  return z.string().min(LIMITS.passwordMin).max(LIMITS.passwordMax);
}

/** Login only: never tighter than what an older policy let people store. */
export function loginPassword() {
  return z.string().min(1).max(LIMITS.passwordMax);
}

export const inviteToken = z.string().regex(/^[0-9a-f]{64}$/);

/** Empty clears the page password; anything else is 8-200 characters after trimming. */
export function pagePassword() {
  return z
    .string()
    .trim()
    .max(LIMITS.passwordMax)
    .refine(
      (v) => v === "" || v.length >= LIMITS.pagePasswordMin,
      `Must be at least ${LIMITS.pagePasswordMin} characters`,
    );
}

const SLUG_MESSAGE = "lowercase letters, numbers, and dashes only";

/** Monitor and heartbeat slugs, stored page/workspace slugs, and every public lookup. */
export function legacySlug({ min = 1 }: { min?: number } = {}) {
  return z
    .string()
    .min(min)
    .max(LIMITS.slugLegacy)
    .regex(/^[a-z0-9-]+$/, SLUG_MESSAGE);
}

const DNS_LABEL_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** New or changed page and workspace slugs. The reserved-name check is the caller's. */
export function dnsLabelSlug() {
  return z
    .string()
    .min(2)
    .max(LIMITS.dnsLabel)
    .regex(DNS_LABEL_SLUG_RE, "lowercase letters, numbers, and dashes; no dash at either end")
    .refine((v) => v.slice(2, 4) !== "--", "Dashes are not allowed in the 3rd and 4th position");
}

const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

function isPublicHostname(host: string): boolean {
  if (host.length === 0 || host.length > LIMITS.hostname) return false;
  const labels = host.split(".");
  if (labels.length < 2) return false;
  if (!labels.every((label) => HOST_LABEL_RE.test(label))) return false;
  return TLD_RE.test(labels[labels.length - 1] ?? "");
}

/** customDomain only: a fully qualified public DNS name, lower-cased. */
export function publicHostname() {
  return z
    .string()
    .trim()
    .toLowerCase()
    .max(LIMITS.hostname)
    .refine(isPublicHostname, "Enter a domain name such as status.example.com");
}

export function isUnderDomain(host: string, root: string): boolean {
  const h = host.toLowerCase();
  const r = root.toLowerCase();
  return r !== "" && (h === r || h.endsWith(`.${r}`));
}

/** A Host header value: name or IP literal with an optional port. */
export function hostWithPort() {
  return z
    .string()
    .trim()
    .toLowerCase()
    .min(1)
    .max(LIMITS.hostWithPort)
    .regex(/^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?$/);
}

const MONITOR_HOST_RE = /^(?:[A-Za-z0-9._:-]+|\[[0-9A-Fa-f:.]+\])$/;

/** TCP target. Permissive on purpose: private locations probe IPs and internal names. */
export function monitorHost() {
  return z.string().trim().min(1).max(LIMITS.hostname).regex(MONITOR_HOST_RE, "Invalid host");
}

export const port = z.number().int().min(1).max(65535);

export function hostPort() {
  return z.string().trim().max(LIMITS.hostPort);
}

/** Splits `host:port` or `[ipv6]:port`; null unless both halves validate. */
export function parseHostPort(input: string): { host: string; port: number } | null {
  const trimmed = input.trim();
  if (trimmed.length === 0 || trimmed.length > LIMITS.hostPort) return null;
  const bracketed = /^\[([^\]]+)\]:([0-9]{1,5})$/.exec(trimmed);
  const idx = trimmed.lastIndexOf(":");
  const rawHost = bracketed ? bracketed[1] : trimmed.slice(0, Math.max(idx, 0));
  const rawPort = bracketed ? bracketed[2] : trimmed.slice(idx + 1);
  if (!rawHost || !rawPort || !/^[0-9]{1,5}$/.test(rawPort)) return null;
  if (bracketed ? !/^[0-9A-Fa-f:.]+$/.test(rawHost) : !/^[A-Za-z0-9._:-]+$/.test(rawHost)) {
    return null;
  }
  const host = monitorHost().safeParse(rawHost);
  const parsedPort = port.safeParse(Number(rawPort));
  if (!host.success || !parsedPort.success) return null;
  return { host: host.data, port: parsedPort.data };
}

const DNS_NAME_LABEL_RE = /^[A-Za-z0-9_-]{1,63}$/;

function isDnsName(value: string): boolean {
  const host = value.endsWith(".") ? value.slice(0, -1) : value;
  if (host.length === 0) return false;
  const labels = host.split(".");
  if (!labels.every((label) => DNS_NAME_LABEL_RE.test(label))) return false;
  // A numeric or 0x last label is how every IPv4 spelling ends; no TLD looks like that.
  return !/^(?:[0-9]+|0[xX][0-9A-Fa-f]*)$/.test(labels[labels.length - 1] ?? "");
}

/** DNS monitor target: single labels and a trailing dot are fine, IP literals are not. */
export function dnsName() {
  return z
    .string()
    .trim()
    .min(1)
    .max(LIMITS.hostname)
    .refine(isDnsName, "Enter a DNS name such as example.com");
}

function isPrivateIPv4(a: number, b: number, c: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function expandIPv6(text: string): number[] | null {
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string | undefined) =>
    part ? part.split(":").map((group) => Number.parseInt(group, 16)) : [];
  const head = parse(halves[0]);
  const tail = parse(halves[1]);
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? fill !== 0 : fill < 1) return null;
  const groups = [...head, ...Array.from({ length: fill }, () => 0), ...tail];
  return groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

function isPrivateIPv6(groups: number[]): boolean {
  const g = (i: number) => groups[i] ?? 0;
  const embeddedV4Private = () => isPrivateIPv4(g(6) >> 8, g(6) & 0xff, g(7) >> 8);
  const leadingZeros = (count: number) => groups.slice(0, count).every((x) => x === 0);
  if (leadingZeros(6)) return embeddedV4Private();
  if (leadingZeros(5) && g(5) === 0xffff) return embeddedV4Private();
  if (g(0) === 0x64 && g(1) === 0xff9b && groups.slice(2, 6).every((x) => x === 0)) {
    return embeddedV4Private();
  }
  if (g(0) === 0x2002) return isPrivateIPv4(g(1) >> 8, g(1) & 0xff, g(2) >> 8);
  return (g(0) & 0xffc0) === 0xfe80 || (g(0) & 0xfe00) === 0xfc00 || (g(0) & 0xff00) === 0xff00;
}

/**
 * Save-time hint only: true for `localhost` and IP literals in loopback, private,
 * link-local, CGNAT or ULA ranges. It cannot see DNS, so the checker's dial-time
 * guard is the control. Takes a bare host, not host:port.
 */
export function isObviouslyPrivateHost(host: string): boolean {
  let h = host.trim().toLowerCase();
  if (h.endsWith(".")) h = h.slice(0, -1);
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (!/^[a-z0-9._:[\]-]+$/.test(h)) return false;
  if (h.includes(":") && !h.startsWith("[")) h = `[${h}]`;
  let canonical: string;
  try {
    // The URL parser folds every IPv4 spelling (127.1, 0x7f.0.0.1, 2130706433) into dotted form.
    canonical = new URL(`http://${h}/`).hostname;
  } catch {
    return false;
  }
  if (canonical.startsWith("[")) {
    const groups = expandIPv6(canonical.slice(1, -1));
    return groups !== null && isPrivateIPv6(groups);
  }
  const v4 = /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.[0-9]{1,3}$/.exec(canonical);
  return v4 !== null && isPrivateIPv4(Number(v4[1]), Number(v4[2]), Number(v4[3]));
}

function hasUnsafeUrlChar(s: string): boolean {
  return /[\s<>|]/.test(s) || hasControlChar(s);
}

function parseUrl(raw: string): URL | null {
  if (raw === "" || hasUnsafeUrlChar(raw)) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function httpHref(raw: string, max: number): string | null {
  const s = raw.trim();
  // The parser also accepts `http:host` and `http:/host`; only the explicit form is a link.
  if (s.length > max || !/^https?:\/\//i.test(s)) return null;
  const url = parseUrl(s);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  if (url.hostname === "" || url.username !== "" || url.password !== "") return null;
  return url.href.length <= max ? url.href : null;
}

function mailtoHref(raw: string, max: number): string | null {
  const s = raw.trim();
  if (s.length > max || !/^mailto:/i.test(s)) return null;
  const url = parseUrl(s);
  if (url?.protocol !== "mailto:") return null;
  if (!url.pathname.split(",").every((address) => /^[^@]+@[^@]+$/.test(address))) return null;
  return url.href.length <= max ? url.href : null;
}

/** Render-side check for stored values: the normalised http(s) URL, or null to skip the sink. */
export function safeHttpUrl(
  value: string | null | undefined,
  max: number = LIMITS.url,
): string | null {
  return typeof value === "string" ? httpHref(value, max) : null;
}

/** Same for link sinks that also allow mailto:. */
export function safeLinkUrl(
  value: string | null | undefined,
  max: number = LIMITS.url,
): string | null {
  return typeof value === "string" ? (httpHref(value, max) ?? mailtoHref(value, max)) : null;
}

function urlSchema(parse: (raw: string) => string | null, message: string) {
  return z.string().transform((raw, ctx) => {
    const href = parse(raw);
    if (href === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message });
      return z.NEVER;
    }
    return href;
  });
}

function emptyToNull<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess(
    (v) => (v === undefined || v === null || (typeof v === "string" && v.trim() === "") ? null : v),
    schema.nullable(),
  );
}

const HTTP_URL_MESSAGE = "Enter a full http:// or https:// URL without credentials";
const LINK_URL_MESSAGE = "Enter an http(s):// URL or a mailto: address";

/** Parses to the normalised href, so what is stored is what every consumer parses. */
export function httpUrl({ max = LIMITS.url }: { max?: number } = {}) {
  return urlSchema((raw) => httpHref(raw, max), HTTP_URL_MESSAGE);
}

/** httpUrl() for clearable fields: missing or empty becomes null. */
export function optionalHttpUrl(options: { max?: number } = {}) {
  return emptyToNull(httpUrl(options));
}

export function linkUrl({ max = LIMITS.url }: { max?: number } = {}) {
  return urlSchema((raw) => safeLinkUrl(raw, max), LINK_URL_MESSAGE);
}

export function optionalLinkUrl(options: { max?: number } = {}) {
  return emptyToNull(linkUrl(options));
}

/** Also the send-time check for stored channel rows; null means do not post. */
export function safeSlackWebhookUrl(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  if (s.length > LIMITS.slackWebhookUrl || !/^https:\/\//i.test(s)) return null;
  const url = parseUrl(s);
  if (url?.protocol !== "https:" || url.hostname !== "hooks.slack.com") return null;
  if (url.port !== "" || url.username !== "" || url.password !== "") return null;
  if (!url.pathname.startsWith("/services/") && !url.pathname.startsWith("/triggers/")) return null;
  return url.href.length <= LIMITS.slackWebhookUrl ? url.href : null;
}

export function slackWebhookUrl() {
  return urlSchema(
    safeSlackWebhookUrl,
    "Enter a Slack webhook URL starting with https://hooks.slack.com/services/",
  );
}

export const CSS_COLOR_RE =
  /^(#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\(\s*[0-9.,%\s/]+\)|oklch\(\s*[0-9.%\s/a-z]+\))$/i;

export function isCssColor(value: unknown): value is string {
  return typeof value === "string" && value.length <= LIMITS.cssColor && CSS_COLOR_RE.test(value);
}

export function cssColor() {
  return z
    .string()
    .trim()
    .max(LIMITS.cssColor)
    .regex(CSS_COLOR_RE, "Use a hex, rgb() or oklch() colour");
}

function decodeCssEscapes(css: string): string {
  return css
    .replace(/\\([0-9a-f]{1,6})[ \t\r\n\f]?/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
    })
    .replace(/\\(\r\n|[\r\n\f])/g, "")
    .replace(/\\([\s\S])/g, "$1");
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "");
}

const CSS_LOADERS: readonly RegExp[] = [
  /@import/,
  /image-set\s*\(/,
  // src() and image() take a bare string URL wherever url() is accepted.
  /(?<![a-z0-9_-])src\s*\(/,
  /(?<![a-z0-9_-])image\s*\(/,
  /expression\s*\(/,
  /(?<![a-z0-9_-])(?:-ms-)?behavior\s*:/,
  /-moz-binding/,
  // Every url( must open an inline image; anything else is a request to a host the tenant picks.
  /(?<![a-z0-9_-])url\s*\((?!\s*["']?\s*data:image\/[a-z0-9.+-]+[;,])/,
];

/**
 * Whether tenant CSS can sit in a <style> on the public page: it cannot close
 * the element and cannot make a visitor's browser fetch anything.
 *
 * A comment can hide a token from this check or from the browser depending on
 * whether it sits inside a string, so the text is tested with and without
 * comments, each before and after escapes are decoded.
 */
export function isSafeCss(value: unknown): value is string {
  if (typeof value !== "string" || value.length > LIMITS.customCss) return false;
  if (/<\/\s*style/i.test(value)) return false;
  const decoded = decodeCssEscapes(value);
  const variants = [
    value,
    decoded,
    stripCssComments(value),
    stripCssComments(decoded),
    decodeCssEscapes(stripCssComments(value)),
  ];
  return !variants.some((variant) => {
    const text = variant.toLowerCase();
    return /<\/\s*style/.test(text) || CSS_LOADERS.some((re) => re.test(text));
  });
}

/** `<` alone stays legal (media range syntax). Inline `url(data:image/...)` is the only url(). */
export function safeCss() {
  return z
    .string()
    .max(LIMITS.customCss)
    .refine((v) => !/<\/\s*style/i.test(v), "CSS cannot contain a closing </style> tag")
    .refine(
      isSafeCss,
      "CSS cannot load external resources: no url() other than an inline data:image, and no @import or image-set()",
    );
}

/** For text placed in a <style> element. `<\/` is the same CSS and cannot close the element. */
export function escapeStyleText(css: string): string {
  return css.replace(/<\//g, "<\\/");
}

const HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;

export const RESERVED_HEADER_NAMES: readonly string[] = [
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
];

export function isReservedHeaderName(value: string): boolean {
  return RESERVED_HEADER_NAMES.includes(value.trim().toLowerCase());
}

/** Token syntax only. Reserved names are refused by requestHeaders(), not here. */
export function headerName() {
  return z.string().regex(HEADER_NAME_RE, "Invalid header name");
}

export function headerValue() {
  return z
    .string()
    .max(LIMITS.headerValue)
    .refine((v) => !hasControlChar(v, true), "Header values cannot contain control characters");
}

/** Rows with an empty name are dropped first: the form submits blank rows. */
export function requestHeaders() {
  const row = z.object({
    key: headerName().refine(
      (v) => !isReservedHeaderName(v),
      "This header is set by the checker and cannot be overridden",
    ),
    value: headerValue(),
  });
  return z
    .array(z.object({ key: z.string(), value: z.string() }))
    .transform((rows) =>
      rows.map((r) => ({ key: r.key.trim(), value: r.value })).filter((r) => r.key !== ""),
    )
    .pipe(z.array(row).max(LIMITS.headerCount));
}

export function requestBody() {
  return z.string().max(LIMITS.requestBody);
}

const RRULE_FREQS = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"];
const RRULE_DAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const RRULE_KEYS = ["FREQ", "INTERVAL", "BYDAY", "COUNT", "UNTIL", "WKST"];
const RRULE_BYDAY_RE = /^([+-]?[1-5])?(MO|TU|WE|TH|FR|SA|SU)$/;
const RRULE_UNTIL_RE = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/;

function intInRange(value: string, min: number, max: number): boolean {
  if (!/^[0-9]{1,4}$/.test(value)) return false;
  const n = Number(value);
  return n >= min && n <= max;
}

function isRruleUntil(value: string): boolean {
  const m = RRULE_UNTIL_RE.exec(value);
  if (!m) return false;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = m
    .slice(1)
    .map((part) => Number(part ?? 0));
  return (
    year >= 2000 &&
    year <= 2100 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= 31 &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59
  );
}

// rrule only tests its window on matches, so a rule that never matches walks to year 9999.
// Every shape allowed here matches within a few steps: no ordinal a month cannot satisfy
// (6MO), no mix of plain and ordinal days (rrule matches nothing), and no weekday filter
// on a daily rule that steps in whole weeks.
function isRrulePartValue(key: string, value: string, freq: string | undefined): boolean {
  switch (key) {
    case "FREQ":
      return RRULE_FREQS.includes(value);
    case "INTERVAL":
      return intInRange(value, 1, 366);
    case "COUNT":
      return intInRange(value, 1, 1000);
    case "UNTIL":
      return isRruleUntil(value);
    case "WKST":
      return RRULE_DAYS.includes(value);
    case "BYDAY": {
      const days = value.split(",");
      const ordinals = days.map((day) => RRULE_BYDAY_RE.exec(day)?.[1]);
      const withOrdinal = ordinals.filter((ordinal) => ordinal !== undefined).length;
      return (
        days.length <= 7 &&
        new Set(days).size === days.length &&
        days.every((day) => RRULE_BYDAY_RE.test(day)) &&
        (withOrdinal === 0 || (freq === "MONTHLY" && withOrdinal === days.length))
      );
    }
    default:
      return false;
  }
}

/**
 * The rule in canonical form, or null when it is anything but the cheap allowlisted
 * shape. Hand this string, not the stored one, to rrule so both parse the same text.
 */
export function normalizeRecurrenceRule(input: string | null | undefined): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (trimmed.length === 0 || trimmed.length > LIMITS.recurrenceRule) return null;
  // ASCII only before upper-casing: `ı`.toUpperCase() is `I`.
  if (!/^[\x21-\x7e]+$/.test(trimmed)) return null;
  const upper = trimmed.toUpperCase();
  const body = upper.startsWith("RRULE:") ? upper.slice("RRULE:".length) : upper;

  const parts = new Map<string, string>();
  for (const part of body.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) return null;
    const key = part.slice(0, eq);
    if (!RRULE_KEYS.includes(key) || parts.has(key)) return null;
    parts.set(key, part.slice(eq + 1));
  }

  const freq = parts.get("FREQ");
  if (freq === undefined) return null;
  if (parts.has("COUNT") && parts.has("UNTIL")) return null;
  if (freq === "DAILY" && parts.has("BYDAY") && (parts.get("INTERVAL") ?? "1") !== "1") return null;
  for (const [key, value] of parts) {
    if (!isRrulePartValue(key, value, freq)) return null;
  }
  return RRULE_KEYS.filter((key) => parts.has(key))
    .map((key) => `${key}=${parts.get(key)}`)
    .join(";");
}

export function isSafeRecurrenceRule(input: string | null | undefined): boolean {
  return normalizeRecurrenceRule(input) !== null;
}

/** Parses to the canonical rule (upper case, no `RRULE:` prefix). */
export function recurrenceRule() {
  return z.string().transform((raw, ctx) => {
    const rule = normalizeRecurrenceRule(raw);
    if (rule === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Use FREQ=DAILY, WEEKLY, MONTHLY or YEARLY with optional INTERVAL, BYDAY, COUNT, UNTIL or WKST",
      });
      return z.NEVER;
    }
    return rule;
  });
}

type DateInput = string | Date;

interface DateRangeValue {
  startsAt: DateInput;
  endsAt: DateInput;
  recurrenceUntil?: DateInput | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * superRefine for an object with startsAt / endsAt / optional recurrenceUntil.
 * The past bound on startsAt is what keeps a recurrence walk short on the public path.
 */
export function dateRange({
  maxPastDays,
  maxFutureDays,
  maxSpanDays,
}: {
  maxPastDays: number;
  maxFutureDays: number;
  maxSpanDays?: number;
}) {
  return (value: DateRangeValue, ctx: z.RefinementCtx): void => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: [path] });
    const start = new Date(value.startsAt).getTime();
    const end = new Date(value.endsAt).getTime();
    if (Number.isNaN(start) || Number.isNaN(end)) {
      issue(Number.isNaN(start) ? "startsAt" : "endsAt", "Invalid date");
      return;
    }

    const now = Date.now();
    if (start < now - maxPastDays * DAY_MS) {
      issue("startsAt", `Start cannot be more than ${maxPastDays} days in the past`);
    }
    if (start > now + maxFutureDays * DAY_MS) {
      issue("startsAt", `Start cannot be more than ${maxFutureDays} days ahead`);
    }
    if (end <= start) issue("endsAt", "End must be after the start");
    if (maxSpanDays !== undefined && end - start > maxSpanDays * DAY_MS) {
      issue("endsAt", `Cannot be longer than ${maxSpanDays} days`);
    }
    if (value.recurrenceUntil !== undefined && value.recurrenceUntil !== null) {
      const until = new Date(value.recurrenceUntil).getTime();
      if (Number.isNaN(until) || until <= start) {
        issue("recurrenceUntil", "Recurrence must end after the start");
      }
    }
  };
}
