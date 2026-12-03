import { describe, expect, test } from "bun:test";
import { clipMrkdwn, escapeMrkdwn, slackLink } from "./templates";

describe("escapeMrkdwn", () => {
  test("neutralises mentions and links", () => {
    expect(escapeMrkdwn("<!channel>")).toBe("&lt;!channel&gt;");
    expect(escapeMrkdwn("<!here> <@U123> <#C123>")).toBe(
      "&lt;!here&gt; &lt;@U123&gt; &lt;#C123&gt;",
    );
    expect(escapeMrkdwn("<https://evil.example|Click here>")).toBe(
      "&lt;https://evil.example|Click here&gt;",
    );
    expect(escapeMrkdwn("a & b")).toBe("a &amp; b");
  });

  test("does not let a pre-escaped entity through as markup", () => {
    expect(escapeMrkdwn("&lt;!channel&gt;")).toBe("&amp;lt;!channel&amp;gt;");
  });

  test("leaves no raw control character behind", () => {
    const out = escapeMrkdwn("<<>>&&<!channel><url|label>");
    expect(out).not.toMatch(/[<>]/);
    expect(out.replace(/&(amp|lt|gt);/g, "")).not.toContain("&");
  });

  test("takes non-strings", () => {
    expect(escapeMrkdwn(null)).toBe("");
    expect(escapeMrkdwn(undefined)).toBe("");
    expect(escapeMrkdwn(503)).toBe("503");
  });
});

describe("clipMrkdwn", () => {
  test("short text is only escaped", () => {
    expect(clipMrkdwn("a < b", 100)).toBe("a &lt; b");
  });

  test("a 3000-character message fits the limit it is given", () => {
    const out = clipMrkdwn("x".repeat(3000), 1000);
    expect(out.length).toBe(1000);
    expect(out.endsWith("…")).toBe(true);
    expect(clipMrkdwn("x".repeat(3000), 3000)).toBe("x".repeat(3000));
  });

  test("the limit counts escaped length", () => {
    const out = clipMrkdwn("&".repeat(3000), 3000);
    expect(out.length).toBeLessThanOrEqual(3000);
    expect(out).toMatch(/^(&amp;)+…$/);
  });

  test("never cuts inside an entity", () => {
    for (let max = 2; max < 40; max++) {
      const out = clipMrkdwn("<!channel> & <https://evil.example|x> ".repeat(100), max);
      expect(out.length).toBeLessThanOrEqual(max);
      expect(out).not.toMatch(/[<>]/);
      expect(out.replace(/&(amp|lt|gt);/g, "")).not.toContain("&");
    }
  });

  test("a mention split by the cut stays inert", () => {
    const out = clipMrkdwn(`${"x".repeat(2990)}<!channel>`, 3000);
    expect(out.length).toBeLessThanOrEqual(3000);
    expect(out).not.toContain("<");
  });
});

describe("slackLink", () => {
  test("links http and https", () => {
    expect(slackLink("https://example.com/health")).toBe("<https://example.com/health>");
    expect(slackLink("http://example.com", "Example")).toBe("<http://example.com|Example>");
  });

  test("refuses everything that is not an http(s) URL", () => {
    for (const bad of [
      "",
      "   ",
      null,
      undefined,
      "!channel",
      "javascript:alert(1)",
      "slack://open",
      "mailto:a@example.com",
      "example.com",
      "https://example.com/a b",
      "https://example.com/\nx",
      `https://example.com/${"a".repeat(1500)}`,
    ]) {
      expect(slackLink(bad)).toBeNull();
    }
  });

  test("the URL cannot close the link or forge its label", () => {
    expect(slackLink("https://example.com/a|Totally-safe")).toBe(
      "<https://example.com/a%7CTotally-safe>",
    );
    expect(slackLink("https://example.com/a>*<!channel>")).toBe(
      "<https://example.com/a%3E*%3C!channel%3E>",
    );
    expect(slackLink("https://example.com/?a=1&b=2")).toBe("<https://example.com/?a=1&amp;b=2>");
  });

  test("the label is escaped and clipped", () => {
    expect(slackLink("https://example.com", "<!channel> & co")).toBe(
      "<https://example.com|&lt;!channel&gt; &amp; co>",
    );
    expect(slackLink("https://example.com", "a|b>c")).toBe("<https://example.com|a|b&gt;c>");
    const long = slackLink("https://example.com", "x".repeat(3000)) ?? "";
    expect(long.length).toBeLessThanOrEqual("<https://example.com|>".length + 200);
  });

  test("a URL that would overrun the block once escaped is dropped", () => {
    expect(slackLink(`https://example.com/?${"&".repeat(1400)}`)).toBeNull();
  });
});
