import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  CSS_COLOR_RE,
  cleanMultiLine,
  cleanSingleLine,
  cssColor,
  dateRange,
  dnsLabelSlug,
  dnsName,
  email,
  escapeLike,
  escapeStyleText,
  headerName,
  headerValue,
  hostPort,
  hostWithPort,
  httpUrl,
  inviteToken,
  isCssColor,
  isObviouslyPrivateHost,
  isReservedHeaderName,
  isSafeCss,
  isSafeRecurrenceRule,
  isUnderDomain,
  isUuid,
  LIMITS,
  legacySlug,
  linkUrl,
  loginPassword,
  longText,
  monitorHost,
  name,
  normalizeRecurrenceRule,
  optionalHttpUrl,
  optionalLinkUrl,
  optionalText,
  pagePassword,
  pagination,
  parseHostPort,
  password,
  port,
  publicHostname,
  recurrenceRule,
  requestBody,
  requestHeaders,
  safeCss,
  safeHttpUrl,
  safeLinkUrl,
  safeSlackWebhookUrl,
  searchQuery,
  slackWebhookUrl,
  title,
  UUID_RE,
  uuid,
  uuidList,
} from "./index";

const ok = (schema: z.ZodTypeAny, value: unknown) => schema.safeParse(value).success;
const out = (schema: z.ZodTypeAny, value: unknown) => {
  const r = schema.safeParse(value);
  if (!r.success) throw new Error(`expected ${JSON.stringify(value)} to parse`);
  return r.data;
};

const ID_A = "3f2b8c1e-5d47-4a9b-8e21-0c6d7f9a1b23";
const ID_B = "7a1d4e90-2b3c-4f5a-9d8e-1f2a3b4c5d6e";

describe("text", () => {
  test("cleanSingleLine trims and refuses control characters and line breaks", () => {
    expect(cleanSingleLine("  api  ")).toBe("api");
    expect(cleanSingleLine("a\nb")).toBeNull();
    expect(cleanSingleLine("a\tb")).toBeNull();
    expect(cleanSingleLine("a\u0000b")).toBeNull();
    expect(cleanSingleLine("a\u007fb")).toBeNull();
    expect(cleanSingleLine("a b")).toBeNull();
    expect(cleanSingleLine("Zürich – 東京")).toBe("Zürich – 東京");
  });

  test("cleanMultiLine keeps tabs and newlines, drops NUL, C0, noncharacters and lone surrogates", () => {
    expect(cleanMultiLine("  a\n\tb\r\n  ")).toBe("a\n\tb");
    expect(cleanMultiLine("a\u0000b\u0001c\u001bd")).toBe("abcd");
    expect(cleanMultiLine("a￾b￿c")).toBe("abc");
    expect(cleanMultiLine("a\ud83db")).toBe("ab");
    expect(cleanMultiLine("a\ude00b")).toBe("ab");
    expect(cleanMultiLine("ok 😀 `code` <b>")).toBe("ok 😀 `code` <b>");
  });

  test("name is a trimmed, non-empty single line capped at the column width", () => {
    expect(out(name(), "  API  ")).toBe("API");
    expect(ok(name(), "   ")).toBe(false);
    expect(ok(name(), "a\nb")).toBe(false);
    expect(ok(name(), "a\u0000b")).toBe(false);
    expect(ok(name(), "x".repeat(200))).toBe(true);
    expect(ok(name(), "x".repeat(201))).toBe(false);
    expect(ok(name(100), "x".repeat(101))).toBe(false);
    expect(ok(title(), "x".repeat(300))).toBe(true);
    expect(ok(title(), "x".repeat(301))).toBe(false);
  });

  test("longText keeps newlines, refuses whitespace-only input", () => {
    expect(out(longText(), " line 1\nline 2 ")).toBe("line 1\nline 2");
    expect(ok(longText(), " \n\t ")).toBe(false);
    expect(ok(longText(), "\u0000")).toBe(false);
    expect(ok(longText(), "x".repeat(5000))).toBe(true);
    expect(ok(longText(), "x".repeat(5001))).toBe(false);
    expect(ok(longText(10), "x".repeat(11))).toBe(false);
  });

  test("optionalText turns empty, blank and missing into null", () => {
    expect(out(optionalText(2000), "")).toBeNull();
    expect(out(optionalText(2000), "   ")).toBeNull();
    expect(out(optionalText(2000), null)).toBeNull();
    expect(out(optionalText(2000), undefined)).toBeNull();
    expect(out(optionalText(2000), " a\nb ")).toBe("a\nb");
    expect(ok(optionalText(5), "x".repeat(6))).toBe(false);
  });

  test("searchQuery trims, caps at 100 and treats a missing param as empty", () => {
    expect(out(searchQuery, "  api ")).toBe("api");
    expect(out(searchQuery, null)).toBe("");
    expect(out(searchQuery, undefined)).toBe("");
    expect(ok(searchQuery, "x".repeat(100))).toBe(true);
    expect(ok(searchQuery, "x".repeat(101))).toBe(false);
    expect(ok(searchQuery, "a\u0000b")).toBe(false);
  });

  test("escapeLike neutralises LIKE wildcards and the escape character", () => {
    expect(escapeLike("100%_done\\")).toBe("100\\%\\_done\\\\");
    expect(escapeLike("plain")).toBe("plain");
  });

  test("pagination coerces, defaults and bounds", () => {
    const schema = z.object(pagination);
    expect(schema.parse({})).toEqual({ offset: 0, limit: 25 });
    expect(schema.parse({ offset: null, limit: "" })).toEqual({ offset: 0, limit: 25 });
    expect(schema.parse({ offset: "40", limit: "50" })).toEqual({ offset: 40, limit: 50 });
    expect(schema.parse({ limit: "100" }).limit).toBe(50);
    expect(schema.parse({ limit: "0" }).limit).toBe(1);
    expect(schema.parse({ limit: "-3" }).limit).toBe(1);
    expect(schema.safeParse({ limit: "abc" }).success).toBe(false);
    expect(schema.safeParse({ limit: "1.5" }).success).toBe(false);
    expect(schema.safeParse({ offset: "-1" }).success).toBe(false);
    expect(schema.safeParse({ offset: "1.5" }).success).toBe(false);
    expect(schema.safeParse({ offset: "abc" }).success).toBe(false);
    expect(schema.safeParse({ offset: "Infinity" }).success).toBe(false);
  });
});

describe("identity", () => {
  test("uuid helpers agree on shape", () => {
    expect(isUuid(ID_A)).toBe(true);
    expect(isUuid(ID_A.toUpperCase())).toBe(true);
    expect(UUID_RE.test(`${ID_A}\n`)).toBe(false);
    expect(isUuid("api-gateway")).toBe(false);
    expect(isUuid(`${ID_A}'--`)).toBe(false);
    expect(isUuid(undefined)).toBe(false);
    expect(ok(uuid, ID_A)).toBe(true);
    expect(ok(uuid, "not-a-uuid")).toBe(false);
  });

  test("uuidList de-duplicates case-insensitively before the length check", () => {
    expect(out(uuidList(), [ID_A, ID_A.toUpperCase(), ID_B])).toEqual([ID_A, ID_B]);
    expect(ok(uuidList(1), [ID_A, ID_A, ID_A])).toBe(true);
    expect(ok(uuidList(1), [ID_A, ID_B])).toBe(false);
    expect(ok(uuidList(), [ID_A, "x"])).toBe(false);
    expect(out(uuidList().default([]), undefined)).toEqual([]);
  });

  test("email trims and lower-cases", () => {
    expect(out(email(), "  Ada@Example.COM ")).toBe("ada@example.com");
    expect(ok(email(), "not-an-email")).toBe(false);
    expect(ok(email(), "a@b.co\r\nBcc: x@y.z")).toBe(false);
    expect(ok(email(), `${"a".repeat(320)}@example.com`)).toBe(false);
  });

  test("password policies", () => {
    expect(ok(password(), "1234567")).toBe(false);
    expect(ok(password(), "12345678")).toBe(true);
    expect(ok(password(), "x".repeat(201))).toBe(false);
    expect(ok(loginPassword(), "a")).toBe(true);
    expect(ok(loginPassword(), "")).toBe(false);
    expect(ok(loginPassword(), "x".repeat(201))).toBe(false);
  });

  test("inviteToken is exactly 64 lowercase hex characters", () => {
    expect(ok(inviteToken, "a".repeat(64))).toBe(true);
    expect(ok(inviteToken, "A".repeat(64))).toBe(false);
    expect(ok(inviteToken, "a".repeat(63))).toBe(false);
    expect(ok(inviteToken, `${"a".repeat(63)}/`)).toBe(false);
    expect(ok(inviteToken, `${"a".repeat(64)}\n`)).toBe(false);
  });

  test("pagePassword is empty or at least 8 characters after trimming", () => {
    expect(out(pagePassword(), "")).toBe("");
    expect(out(pagePassword(), "   ")).toBe("");
    expect(out(pagePassword(), "  hunter22  ")).toBe("hunter22");
    expect(ok(pagePassword(), "short")).toBe(false);
    expect(ok(pagePassword(), "  1234567  ")).toBe(false);
    expect(ok(pagePassword(), "x".repeat(201))).toBe(false);
  });
});

describe("slugs and hosts", () => {
  test("legacySlug keeps what is already stored", () => {
    expect(ok(legacySlug(), "a")).toBe(true);
    expect(ok(legacySlug({ min: 2 }), "a")).toBe(false);
    expect(ok(legacySlug(), "-edge-")).toBe(true);
    expect(ok(legacySlug(), "x".repeat(80))).toBe(true);
    expect(ok(legacySlug(), "x".repeat(81))).toBe(false);
    expect(ok(legacySlug(), "")).toBe(false);
    for (const bad of ["Api", "a_b", "a.b", "a/b", "../x", "a b", "a\n", "a%2f"]) {
      expect(ok(legacySlug(), bad)).toBe(false);
    }
  });

  test("dnsLabelSlug is a valid, non-deceptive DNS label", () => {
    for (const good of ["ab", "acme", "acme-status", "a1", "x".repeat(63), "a-b-c"]) {
      expect(ok(dnsLabelSlug(), good)).toBe(true);
    }
    for (const bad of [
      "a",
      "-acme",
      "acme-",
      "xn--80ak6aa92e",
      "ab--cd",
      "Acme",
      "ac_me",
      "ac.me",
      "x".repeat(64),
      "acme\n",
      "",
    ]) {
      expect(ok(dnsLabelSlug(), bad)).toBe(false);
    }
    expect(ok(dnsLabelSlug(), "a--b")).toBe(true);
  });

  test("publicHostname lower-cases and accepts only fully qualified names", () => {
    expect(out(publicHostname(), "  Status.Example.COM ")).toBe("status.example.com");
    expect(ok(publicHostname(), "status.xn--bcher-kva.example")).toBe(true);
    expect(ok(publicHostname(), "status.example.xn--p1ai")).toBe(true);
    for (const bad of [
      "localhost",
      "example.com.",
      "127.0.0.1",
      "10.0.0.1",
      "2130706433",
      "0x7f.0.0.1",
      "status.example.123",
      "[::1]",
      "::1",
      "-a.example.com",
      "a-.example.com",
      "a..example.com",
      ".example.com",
      "exa_mple.com",
      "example.com:8080",
      "example.com/path",
      "user@example.com",
      "exa mple.com",
      "https://example.com",
      "*.example.com",
      "example.c",
      `${"a".repeat(64)}.example.com`,
      `${"a.".repeat(126)}com`,
      "",
    ]) {
      expect(ok(publicHostname(), bad)).toBe(false);
    }
  });

  test("isUnderDomain matches the apex and subdomains only", () => {
    expect(isUnderDomain("openmonitor.app", "openmonitor.app")).toBe(true);
    expect(isUnderDomain("Acme.OpenMonitor.app", "openmonitor.app")).toBe(true);
    expect(isUnderDomain("a.b.openmonitor.app", "OPENMONITOR.APP")).toBe(true);
    expect(isUnderDomain("evilopenmonitor.app", "openmonitor.app")).toBe(false);
    expect(isUnderDomain("openmonitor.app.evil.com", "openmonitor.app")).toBe(false);
    expect(isUnderDomain("status.example.com", "")).toBe(false);
  });

  test("hostWithPort accepts Host header shapes only", () => {
    expect(out(hostWithPort(), "Acme.OpenMonitor.app:5003")).toBe("acme.openmonitor.app:5003");
    expect(ok(hostWithPort(), "localhost")).toBe(true);
    expect(ok(hostWithPort(), "127.0.0.1:5003")).toBe(true);
    expect(ok(hostWithPort(), "[::1]:5003")).toBe(true);
    for (const bad of [
      "",
      "a b",
      "a/b",
      "a@b",
      "a?b",
      "a%b",
      "a:b",
      "a:123456",
      "a\nb",
      "a,b",
      "x".repeat(260),
    ]) {
      expect(ok(hostWithPort(), bad)).toBe(false);
    }
  });

  test("monitorHost is permissive about what a host is, strict about its characters", () => {
    for (const good of ["example.com", "postgres", "127.0.0.1", "db_1.internal", "::1", "[::1]"]) {
      expect(ok(monitorHost(), good)).toBe(true);
    }
    for (const bad of ["", "a b", "a/b", "a@b", "a\nb", "a;b", "[::1", "x".repeat(254)]) {
      expect(ok(monitorHost(), bad)).toBe(false);
    }
    expect(ok(monitorHost(), "x".repeat(253))).toBe(true);
  });

  test("port and hostPort", () => {
    expect(ok(port, 1)).toBe(true);
    expect(ok(port, 65535)).toBe(true);
    expect(ok(port, 0)).toBe(false);
    expect(ok(port, 65536)).toBe(false);
    expect(ok(port, 80.5)).toBe(false);
    expect(out(hostPort(), "  example.com:443 ")).toBe("example.com:443");
    expect(ok(hostPort(), "x".repeat(262))).toBe(false);
  });

  test("parseHostPort splits host:port and [ipv6]:port", () => {
    expect(parseHostPort(" example.com:443 ")).toEqual({ host: "example.com", port: 443 });
    expect(parseHostPort("127.0.0.1:8080")).toEqual({ host: "127.0.0.1", port: 8080 });
    expect(parseHostPort("postgres:5432")).toEqual({ host: "postgres", port: 5432 });
    expect(parseHostPort("[2001:db8::1]:443")).toEqual({ host: "2001:db8::1", port: 443 });
    for (const bad of [
      "",
      "example.com",
      ":443",
      "example.com:",
      "example.com:0",
      "example.com:65536",
      "example.com:44a",
      "example.com:4 4",
      "example.com:-1",
      "example.com:1e3",
      "exa mple.com:443",
      "a/b:443",
      "[::1]443",
      "[evil.com/x]:443",
      `${"x".repeat(254)}:443`,
    ]) {
      expect(parseHostPort(bad)).toBeNull();
    }
  });

  test("dnsName allows single labels and a trailing dot, not IP literals", () => {
    for (const good of ["example.com", "example.com.", "localhost", "_dmarc.example.com", "a"]) {
      expect(ok(dnsName(), good)).toBe(true);
    }
    for (const bad of [
      "",
      ".",
      "127.0.0.1",
      "127.1",
      "2130706433",
      "0x7f.0.0.1",
      "0x7f000001",
      "::1",
      "[::1]",
      "a..b",
      "a b.com",
      "a/b.com",
      "example.com:53",
      `${"a".repeat(64)}.com`,
      `${"a.".repeat(127)}com`,
    ]) {
      expect(ok(dnsName(), bad)).toBe(false);
    }
  });

  test("isObviouslyPrivateHost flags localhost and private IP literals in any spelling", () => {
    for (const host of [
      "localhost",
      "LOCALHOST.",
      "app.localhost",
      "127.0.0.1",
      "127.1",
      "2130706433",
      "0x7f.0.0.1",
      "0177.0.0.1",
      "0.0.0.0",
      "10.1.2.3",
      "172.16.0.1",
      "192.0.0.1",
      "::ffff:192.0.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "198.18.0.1",
      "::1",
      "[::1]",
      "::",
      "fe80::1",
      "fd00::1",
      "fdaa:0:1::3",
      "::ffff:127.0.0.1",
      "[::ffff:a00:1]",
      "64:ff9b::a00:1",
    ]) {
      expect(isObviouslyPrivateHost(host)).toBe(true);
    }
    for (const host of [
      "example.com",
      "postgres",
      "internal.corp",
      "8.8.8.8",
      "172.32.0.1",
      "192.0.1.1",
      "192.0.2.1",
      "100.128.0.1",
      "2606:4700:4700::1111",
      "::ffff:8.8.8.8",
      "evil.com/@127.0.0.1",
      "",
    ]) {
      expect(isObviouslyPrivateHost(host)).toBe(false);
    }
  });
});

describe("urls", () => {
  test("httpUrl stores the normalised href", () => {
    expect(out(httpUrl(), "  HTTPS://Example.COM/a?b=1#c ")).toBe("https://example.com/a?b=1#c");
    expect(out(httpUrl(), "http://localhost:3000")).toBe("http://localhost:3000/");
    expect(out(httpUrl(), "http://127.0.0.1:8080/health")).toBe("http://127.0.0.1:8080/health");
    expect(out(httpUrl(), "http://[::1]:8080/")).toBe("http://[::1]:8080/");
    expect(out(httpUrl(), "https://bücher.example/")).toBe("https://xn--bcher-kva.example/");
    expect(out(httpUrl(), "https://a.com\\@b.com/")).toBe("https://a.com/@b.com/");
  });

  test("httpUrl rejects every scheme but http and https", () => {
    for (const bad of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "javascript://example.com/%0aalert(1)",
      "data:text/html,<script>alert(1)</script>",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "ftp://example.com/",
      "gopher://example.com/",
      "blob:https://example.com/x",
      "mailto:a@example.com",
      "//example.com/x",
      "/relative",
      "example.com",
      "",
      "   ",
    ]) {
      expect(ok(httpUrl(), bad)).toBe(false);
      expect(safeHttpUrl(bad)).toBeNull();
    }
  });

  test("httpUrl rejects credentials, whitespace, control characters and < > |", () => {
    for (const bad of [
      "https://user:pass@example.com/",
      "https://user@example.com/",
      "https://example.com@evil.com/",
      "https://exa mple.com/",
      "https://example.com/a b",
      "https://example.com/a\tb",
      "https://example.com/a\nb",
      "java\nscript://example.com",
      "https://example.com/\u0000",
      "https://example.com/\u007f",
      "https://example.com/<script>",
      "https://example.com/a>b",
      "https://example.com/a|b",
      "https://example.com/|<!channel>",
      "http:example.com",
      "http:/example.com",
      "https://",
      "https:///",
      "https://exa%mple.com/",
      "https://example.com:99999/",
    ]) {
      expect(ok(httpUrl(), bad)).toBe(false);
      expect(safeHttpUrl(bad)).toBeNull();
    }
  });

  test("httpUrl caps both the input and the encoded result", () => {
    const base = "https://example.com/";
    expect(ok(httpUrl(), base + "a".repeat(2048 - base.length))).toBe(true);
    expect(ok(httpUrl(), base + "a".repeat(2049 - base.length))).toBe(false);
    expect(ok(httpUrl(), base + "é".repeat(1000))).toBe(false);
    expect(ok(httpUrl({ max: 30 }), "https://example.com/0123456789a")).toBe(false);
  });

  test("safeHttpUrl is the same check for render sinks", () => {
    expect(safeHttpUrl("https://cdn.example.com/logo.png")).toBe(
      "https://cdn.example.com/logo.png",
    );
    expect(safeHttpUrl(null)).toBeNull();
    expect(safeHttpUrl(undefined)).toBeNull();
    expect(safeHttpUrl('https://example.com/"onerror="alert(1)')).toBe(
      "https://example.com/%22onerror=%22alert(1)",
    );
  });

  test("optionalHttpUrl maps empty and missing to null", () => {
    expect(out(optionalHttpUrl(), "")).toBeNull();
    expect(out(optionalHttpUrl(), "  ")).toBeNull();
    expect(out(optionalHttpUrl(), null)).toBeNull();
    expect(out(optionalHttpUrl(), undefined)).toBeNull();
    expect(out(optionalHttpUrl(), "https://example.com")).toBe("https://example.com/");
    expect(ok(optionalHttpUrl(), "javascript:alert(1)")).toBe(false);
    expect(ok(optionalHttpUrl(), "data:image/png;base64,AAAA")).toBe(false);
  });

  test("linkUrl adds mailto with a real address", () => {
    expect(out(linkUrl(), "https://example.com/contact")).toBe("https://example.com/contact");
    expect(out(linkUrl(), "mailto:support@example.com")).toBe("mailto:support@example.com");
    expect(out(linkUrl(), "MAILTO:a@example.com?subject=Hi")).toBe(
      "mailto:a@example.com?subject=Hi",
    );
    for (const bad of [
      "mailto:",
      "mailto:?subject=x",
      "mailto:@example.com",
      "mailto:support@",
      "mailto:support",
      "mailto:a@b.com <x>",
      "javascript:alert(1)",
      "data:text/html,x",
      "tel:+15551234",
      "https://user@example.com/",
    ]) {
      expect(ok(linkUrl(), bad)).toBe(false);
      expect(safeLinkUrl(bad)).toBeNull();
    }
    expect(out(optionalLinkUrl(), "")).toBeNull();
    expect(out(optionalLinkUrl(), "mailto:a@example.com")).toBe("mailto:a@example.com");
  });

  test("slackWebhookUrl only accepts hooks.slack.com over https", () => {
    const hook = "https://hooks.slack.com/services/T000/B000/XXXX";
    expect(out(slackWebhookUrl(), ` ${hook} `)).toBe(hook);
    expect(ok(slackWebhookUrl(), "https://hooks.slack.com/triggers/T000/123/abc")).toBe(true);
    expect(safeSlackWebhookUrl(hook)).toBe(hook);
    for (const bad of [
      "http://hooks.slack.com/services/T000/B000/XXXX",
      "https://hooks.slack.com.evil.com/services/T/B/X",
      "https://evil.com/services/T/B/X?hooks.slack.com",
      "https://hooks.slack.com@evil.com/services/T/B/X",
      "https://evil.com\\@hooks.slack.com/services/T/B/X",
      "https://hooks.slack.com:8443/services/T/B/X",
      "https://hooks.slack.com./services/T/B/X",
      "https://hooks.slack.com/",
      "https://hooks.slack.com/api/chat.postMessage",
      "https://hooks.slack.com/services/../api/x",
      "https://hooks.slack.com/services/%2e%2e/api/x",
      "https://hooks.slack.com/services",
      "https://169.254.169.254/services/x",
      "https://localhost/services/x",
      "https:hooks.slack.com/services/T/B/X",
      "https://hooks.slack.com/services/T/B/X\nHost: evil",
      `https://hooks.slack.com/services/${"x".repeat(512)}`,
      "",
    ]) {
      expect(ok(slackWebhookUrl(), bad)).toBe(false);
      expect(safeSlackWebhookUrl(bad)).toBeNull();
    }
    expect(safeSlackWebhookUrl(null)).toBeNull();
  });
});

describe("css", () => {
  test("cssColor accepts hex, rgb and oklch", () => {
    for (const good of [
      "#fff",
      "#FFFF",
      "#a1b2c3",
      "#a1b2c3d4",
      "rgb(1, 2, 3)",
      "rgba(1,2,3,0.5)",
      "rgb(10% 20% 30% / 50%)",
      "oklch(0.62 0.19 260)",
      "oklch(62% 0.19 260 / 0.5)",
      "oklch(0.62 0.19 none)",
    ]) {
      expect(ok(cssColor(), good)).toBe(true);
      expect(isCssColor(good)).toBe(true);
      expect(CSS_COLOR_RE.test(good)).toBe(true);
    }
  });

  test("cssColor rejects anything that could leave the declaration", () => {
    for (const bad of [
      "rgb(</style><script>)",
      "rgb(</style><script src=//x.io>)",
      "oklch(</style><script>alert(1)</script>)",
      "rgb(0,0,0);background:url(//evil)",
      "rgb(0,0,0)}body{display:none",
      "oklch(0 0 0);}*{x:y",
      "rgb(url(//evil))",
      "oklch(var(--x))",
      "red",
      "#ff",
      "#fffff",
      "#ggg",
      "#fff;",
      "#fff\n}",
      "expression(alert(1))",
      "rgb()",
      "",
      `#${"f".repeat(9)}`,
      `rgb(${"1".repeat(64)})`,
    ]) {
      expect(ok(cssColor(), bad)).toBe(false);
      expect(isCssColor(bad)).toBe(false);
    }
    expect(isCssColor(null)).toBe(false);
  });

  test("safeCss rejects a closing style tag but not a bare <", () => {
    expect(ok(safeCss(), "@media (width < 600px) { a { color: red } }")).toBe(true);
    expect(ok(safeCss(), "a::before { content: '<b>' }")).toBe(true);
    for (const bad of [
      "</style><script>alert(1)</script>",
      "a{}</STYLE>",
      "a{}</ style>",
      "a{}</\nstyle >",
      "a{}</\tStYlE",
    ]) {
      expect(ok(safeCss(), bad)).toBe(false);
    }
    expect(ok(safeCss(), "a".repeat(20000))).toBe(true);
    expect(ok(safeCss(), "a".repeat(20001))).toBe(false);
  });

  test("safeCss allows inline images and ordinary rules", () => {
    for (const good of [
      "a { color: red }",
      "html { scroll-behavior: smooth; overscroll-behavior: contain }",
      ".logo { background: url(data:image/png;base64,iVBORw0KGgo=) }",
      ".logo { background: url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>\") }",
      ".logo { background: URL( 'data:image/webp;base64,AAAA' ) no-repeat }",
      ".curl { color: red }",
      "/* a note */ a::after { content: '\\201C' }",
      "@media (min-width: 600px) { a { color: red } }",
      "@font-face { font-family: x; src: local('Arial') }",
    ]) {
      expect(isSafeCss(good)).toBe(true);
      expect(ok(safeCss(), good)).toBe(true);
    }
  });

  test("safeCss rejects anything that makes the browser fetch", () => {
    for (const bad of [
      "a { background: url(https://evil.example/x.png) }",
      "a { background: url('//evil.example/x') }",
      'a { background: url( "http://evil.example/x" ) }',
      "a { background: url(/internal) }",
      "a { background: url() }",
      "a { background: URL(https://evil.example/x) }",
      "a { background: url(data:text/html,<script>1</script>) }",
      "a { background: url(data:image) }",
      "a { background: url(data:image/png;base64,AA), url(https://evil.example/x) }",
      "a { background: url (https://evil.example/x) }",
      '@import "https://evil.example/x.css";',
      "@IMPORT url(data:image/png;base64,AA);",
      "@import 'x.css' layer(base);",
      "a { background: image-set('https://evil.example/x' 1x) }",
      'a { background: -webkit-image-set("https://evil.example/x" 1x) }',
      'a { background: src("https://evil.example/x") }',
      "@font-face { font-family: x; src: SRC ('https://evil.example/f.woff2') }",
      'a { background: image("https://evil.example/x") }',
      'a { background: image(ltr "https://evil.example/x", red) }',
      "a { width: expression(alert(1)) }",
      "a { behavior: url(x.htc) }",
      "a { behavior : none }",
      "a { -ms-behavior: none }",
      "a { -moz-binding: none }",
      "@font-face { font-family: x; src: url(https://evil.example/f.woff2) }",
      "a { cursor: url(https://evil.example/c.cur), auto }",
    ]) {
      expect(isSafeCss(bad)).toBe(false);
      expect(ok(safeCss(), bad)).toBe(false);
    }
    expect(isSafeCss(null)).toBe(false);
    expect(isSafeCss("a".repeat(20001))).toBe(false);
  });

  test("safeCss sees through escapes and comments", () => {
    for (const bad of [
      "a { background: \\75rl(https://evil.example/x) }",
      "a { background: \\75 rl(https://evil.example/x) }",
      "a { background: \\000075\\000072\\00006c(https://evil.example/x) }",
      "a { background: u\\72l(https://evil.example/x) }",
      "a { background: \\55RL(https://evil.example/x) }",
      "a { background: ur\\l(https://evil.example/x) }",
      "a { background: url\\(https://evil.example/x) }",
      "a { background: url(\\64 ata:image/png;base64,AA) url(https://evil.example/x) }",
      "a { background: url(/**/https://evil.example/x) }",
      "a { background: ur/**/l(https://evil.example/x) }",
      "a { background: url/* */(https://evil.example/x) }",
      "@im/**/port 'x.css';",
      "@\\69mport 'x.css';",
      "@\\69 mport 'x.css';",
      "@im\\port 'x.css';",
      "a { background: image-/**/set('x' 1x) }",
      "a { background: \\69mage-set('x' 1x) }",
      "a { width: expr/**/ession(1) }",
      "a { width: e\\78pression(1) }",
      "a { beha/**/vior: url(x) }",
      "a { \\62 ehavior: none }",
      "a { -moz-b\\69nding: none }",
      // A comment opener inside a string hides nothing from the browser.
      "a { content: '/*' } b { background: url(https://evil.example/x) } c { content: '*/' }",
      "a { content: '/*' } @import 'x.css'; b { content: '*/' }",
      // An unclosed comment, and an escape that only decodes once the comment is gone.
      "a { color: red } /* url(https://evil.example/x)",
      "a { background: u/**/\\72l(https://evil.example/x) }",
      "a { background: \\75/**/rl(https://evil.example/x) }",
    ]) {
      expect(isSafeCss(bad)).toBe(false);
      expect(ok(safeCss(), bad)).toBe(false);
    }
  });

  test("escapeStyleText leaves nothing that can close the element", () => {
    const escaped = escapeStyleText("a{}</style><script>alert(1)</script></STYLE >");
    expect(/<\/style/i.test(escaped)).toBe(false);
    expect(escaped.includes("</")).toBe(false);
    expect(escaped).toBe("a{}<\\/style><script>alert(1)<\\/script><\\/STYLE >");
    expect(escapeStyleText("@media (width < 600px) {}")).toBe("@media (width < 600px) {}");
  });
});

describe("http probe request", () => {
  test("headerName is an RFC 9110 token", () => {
    for (const good of ["Authorization", "X-Api-Key", "x_custom.header", "a", "Host"]) {
      expect(ok(headerName(), good)).toBe(true);
    }
    for (const bad of [
      "",
      "X Key",
      "X-Key:",
      "X-Key\r\nX-Injected",
      "X-Key\n",
      "X-Kéy",
      "X(Key)",
      "X/Key",
      "x".repeat(129),
    ]) {
      expect(ok(headerName(), bad)).toBe(false);
    }
  });

  test("headerValue rejects CR, LF, NUL and other control characters", () => {
    expect(ok(headerValue(), "Bearer abc.def-123")).toBe(true);
    expect(ok(headerValue(), "a\tb")).toBe(true);
    expect(ok(headerValue(), "")).toBe(true);
    for (const bad of ["a\r\nX-Injected: 1", "a\nb", "a\rb", "a\u0000b", "a\u001bb", "a\u007fb"]) {
      expect(ok(headerValue(), bad)).toBe(false);
    }
    expect(ok(headerValue(), "x".repeat(8192))).toBe(true);
    expect(ok(headerValue(), "x".repeat(8193))).toBe(false);
  });

  test("requestHeaders drops blank rows, then caps and validates", () => {
    expect(
      out(requestHeaders(), [
        { key: "", value: "" },
        { key: "  ", value: "orphan" },
        { key: " Accept ", value: "application/json" },
      ]),
    ).toEqual([{ key: "Accept", value: "application/json" }]);
    const rows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ key: `X-${i}`, value: "v" }));
    expect(ok(requestHeaders(), rows(20))).toBe(true);
    expect(ok(requestHeaders(), rows(21))).toBe(false);
    expect(ok(requestHeaders(), [...rows(20), { key: "", value: "" }])).toBe(true);
    expect(ok(requestHeaders(), [{ key: "X-A", value: "a\r\nX-B: b" }])).toBe(false);
    expect(ok(requestHeaders(), [{ key: "X A", value: "a" }])).toBe(false);
  });

  test("requestHeaders refuses names the checker sets itself", () => {
    for (const key of ["Host", "host", "Content-Length", "TRANSFER-ENCODING", " Connection "]) {
      expect(ok(requestHeaders(), [{ key, value: "x" }])).toBe(false);
      expect(isReservedHeaderName(key)).toBe(true);
    }
    expect(isReservedHeaderName("X-Host")).toBe(false);
    expect(ok(requestHeaders(), [{ key: "X-Forwarded-Host", value: "x" }])).toBe(true);
  });

  test("requestBody is capped at 64 KB", () => {
    expect(ok(requestBody(), "")).toBe(true);
    expect(ok(requestBody(), "x".repeat(65536))).toBe(true);
    expect(ok(requestBody(), "x".repeat(65537))).toBe(false);
  });
});

describe("recurrence rules", () => {
  test("accepts the allowlisted shape and returns it canonical", () => {
    expect(normalizeRecurrenceRule("FREQ=WEEKLY;BYDAY=TU")).toBe("FREQ=WEEKLY;BYDAY=TU");
    expect(normalizeRecurrenceRule("  rrule:byday=mo,we;freq=weekly;interval=2 ")).toBe(
      "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE",
    );
    for (const good of [
      "FREQ=DAILY",
      "FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR",
      "FREQ=DAILY;INTERVAL=1;BYDAY=MO",
      "FREQ=WEEKLY;INTERVAL=366",
      "FREQ=MONTHLY",
      "FREQ=MONTHLY;BYDAY=1MO",
      "FREQ=MONTHLY;BYDAY=-1FR",
      "FREQ=MONTHLY;BYDAY=+2TU,4TU",
      "FREQ=YEARLY;COUNT=1000",
      "FREQ=WEEKLY;UNTIL=20271231",
      "FREQ=WEEKLY;UNTIL=20271231T235959Z",
      "FREQ=WEEKLY;WKST=SU;BYDAY=MO",
    ]) {
      expect(isSafeRecurrenceRule(good)).toBe(true);
    }
    expect(out(recurrenceRule(), "freq=monthly;byday=1mo")).toBe("FREQ=MONTHLY;BYDAY=1MO");
  });

  test("rejects sub-daily frequencies and every key outside the allowlist", () => {
    for (const bad of [
      "FREQ=SECONDLY",
      "FREQ=MINUTELY",
      "FREQ=HOURLY",
      "FREQ=DAILY;BYHOUR=0,1,2",
      "FREQ=DAILY;BYMINUTE=0",
      "FREQ=DAILY;BYSECOND=0",
      "FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30",
      "FREQ=MONTHLY;BYMONTHDAY=31",
      "FREQ=MONTHLY;BYSETPOS=1;BYDAY=MO",
      "FREQ=YEARLY;BYYEARDAY=366",
      "FREQ=YEARLY;BYWEEKNO=53",
      "FREQ=YEARLY;BYEASTER=0",
      "DTSTART=00010101T000000Z;FREQ=DAILY",
      "DTSTART:00010101T000000Z\nRRULE:FREQ=DAILY",
      "FREQ=DAILY\nRRULE:FREQ=SECONDLY",
      "FREQ=DAILY\r\nEXDATE:20250101",
      "RRULE:FREQ=DAILY RRULE:FREQ=SECONDLY",
      "RDATE:20250101T000000Z",
      "EXRULE:FREQ=DAILY",
      "FREQ=DAILY;TZID=UTC",
    ]) {
      expect(isSafeRecurrenceRule(bad)).toBe(false);
      expect(ok(recurrenceRule(), bad)).toBe(false);
    }
  });

  test("rejects rules that can never match", () => {
    for (const bad of [
      "FREQ=MONTHLY;BYDAY=6MO",
      "FREQ=MONTHLY;BYDAY=0MO",
      "FREQ=MONTHLY;BYDAY=-6MO",
      "FREQ=YEARLY;BYDAY=53MO",
      "FREQ=WEEKLY;BYDAY=1MO",
      "FREQ=DAILY;BYDAY=1MO",
      "FREQ=DAILY;INTERVAL=7;BYDAY=MO",
      "FREQ=DAILY;INTERVAL=14;BYDAY=MO,TU",
      "FREQ=MONTHLY;BYDAY=FR,5TU",
    ]) {
      expect(isSafeRecurrenceRule(bad)).toBe(false);
    }
  });

  test("rejects malformed values, duplicates and oversized input", () => {
    for (const bad of [
      "",
      "   ",
      "WEEKLY",
      "BYDAY=MO",
      "FREQ=",
      "FREQ=WEEKLY;",
      ";FREQ=WEEKLY",
      "FREQ=WEEKLY;FREQ=DAILY",
      "FREQ=WEEKLY;BYDAY=MO;BYDAY=TU",
      "FREQ=WEEKLY;BYDAY=MO,MO",
      "FREQ=WEEKLY;BYDAY=XX",
      "FREQ=WEEKLY;BYDAY=",
      "FREQ=WEEKLY;BYDAY=MO,",
      "FREQ=WEEKLY;INTERVAL=0",
      "FREQ=WEEKLY;INTERVAL=367",
      "FREQ=WEEKLY;INTERVAL=-1",
      "FREQ=WEEKLY;INTERVAL=1.5",
      "FREQ=WEEKLY;INTERVAL=1e2",
      "FREQ=WEEKLY;COUNT=0",
      "FREQ=WEEKLY;COUNT=1001",
      "FREQ=WEEKLY;COUNT=5;UNTIL=20271231",
      "FREQ=WEEKLY;UNTIL=99991231",
      "FREQ=WEEKLY;UNTIL=20271331",
      "FREQ=WEEKLY;UNTIL=2027-12-31",
      "FREQ=WEEKLY;UNTIL=20271231T250000Z",
      "FREQ=WEEKLY;WKST=XX",
      "FREQ=WEEKLY; BYDAY=MO",
      "FREQ=DAıLY",
      "FREQ=WEEKLY;ıNTERVAL=2",
      `FREQ=WEEKLY;BYDAY=${"MO,".repeat(80)}TU`,
    ]) {
      expect(isSafeRecurrenceRule(bad)).toBe(false);
    }
    expect(isSafeRecurrenceRule(null)).toBe(false);
    expect(isSafeRecurrenceRule(undefined)).toBe(false);
    expect(LIMITS.recurrenceRule).toBe(200);
  });
});

describe("dateRange", () => {
  const schema = z
    .object({
      startsAt: z.string().datetime(),
      endsAt: z.string().datetime(),
      recurrenceUntil: z.string().datetime().optional(),
    })
    .superRefine(dateRange({ maxPastDays: 365, maxFutureDays: 730 }));
  const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const paths = (value: unknown) => {
    const r = schema.safeParse(value);
    return r.success ? [] : r.error.issues.map((i) => i.path.join("."));
  };

  test("accepts an ordinary window", () => {
    expect(paths({ startsAt: at(1), endsAt: at(1.1) })).toEqual([]);
    expect(paths({ startsAt: at(-364), endsAt: at(729), recurrenceUntil: at(30) })).toEqual([]);
  });

  test("end must be after start", () => {
    expect(paths({ startsAt: at(2), endsAt: at(1) })).toEqual(["endsAt"]);
    const same = at(1);
    expect(paths({ startsAt: same, endsAt: same })).toEqual(["endsAt"]);
  });

  test("start is bounded in both directions", () => {
    expect(paths({ startsAt: at(-366), endsAt: at(1) })).toEqual(["startsAt"]);
    expect(paths({ startsAt: "0001-01-01T00:00:00Z", endsAt: at(1) })).toEqual(["startsAt"]);
    expect(paths({ startsAt: at(731), endsAt: at(732) })).toEqual(["startsAt"]);
  });

  test("recurrenceUntil must be after start", () => {
    expect(paths({ startsAt: at(2), endsAt: at(3), recurrenceUntil: at(1) })).toEqual([
      "recurrenceUntil",
    ]);
  });

  test("optional span cap", () => {
    const capped = z
      .object({ startsAt: z.date(), endsAt: z.date() })
      .superRefine(dateRange({ maxPastDays: 1, maxFutureDays: 10, maxSpanDays: 2 }));
    const d = (days: number) => new Date(Date.now() + days * 86_400_000);
    expect(capped.safeParse({ startsAt: d(1), endsAt: d(2) }).success).toBe(true);
    expect(capped.safeParse({ startsAt: d(1), endsAt: d(4) }).success).toBe(false);
  });
});

test("LIMITS match the column widths they guard", () => {
  expect(LIMITS).toMatchObject({
    name: 200,
    title: 300,
    description: 2000,
    longText: 5000,
    url: 2048,
    slugLegacy: 80,
    dnsLabel: 63,
    hostname: 253,
    email: 320,
    customCss: 20000,
    headerCount: 20,
    headerValue: 8192,
    requestBody: 65536,
    monitorIds: 1000,
    treeGroups: 50,
    treeListItems: 200,
    treeComponents: 300,
  });
});
