import { describe, expect, test } from "bun:test";
import { MAX_HISTORY_SLUGS, parseHistoryQuery } from "./history-query";

const parse = (qs: string) => parseHistoryQuery(new URLSearchParams(qs));

describe("parseHistoryQuery", () => {
  test("accepts what the page sends", () => {
    expect(parse("slugs=api,web-app&tz=Asia/Dhaka")).toEqual({
      workspace: undefined,
      page: undefined,
      tz: "Asia/Dhaka",
      slugs: ["api", "web-app"],
    });
    expect(parse("slugs=api&tz=America/New_York&workspace=acme&page=default")).toEqual({
      workspace: "acme",
      page: "default",
      tz: "America/New_York",
      slugs: ["api"],
    });
    expect(parse("slugs=api,api&tz=UTC")?.slugs).toEqual(["api"]);
    expect(parse("slugs=api&tz=Etc/GMT%2B5")?.tz).toBe("Etc/GMT+5");
    // Which legacy aliases exist is the runtime's tz data: Bun on Linux has no EST5EDT, Node does.
    for (const tz of ["EST5EDT", "PST8PDT", "W-SU", "GB-Eire", "NZ-CHAT", "GMT+0", "GMT0"]) {
      let known = true;
      try {
        new Intl.DateTimeFormat("en", { timeZone: tz });
      } catch {
        known = false;
      }
      expect(parse(`slugs=api&tz=${encodeURIComponent(tz)}`) !== null).toBe(known);
    }
  });

  test("requires a real timezone", () => {
    for (const tz of [
      "",
      "Mars/Olympus",
      "UTC'; DROP TABLE x;--",
      "../../etc/passwd",
      "Asia/Dhaka?x=1",
      "Asia/Dhaka&host=evil.example",
      `A${"a".repeat(64)}`,
      "Asia Dhaka",
      "+06:00",
    ]) {
      expect(parse(`slugs=api&tz=${encodeURIComponent(tz)}`)).toBeNull();
    }
    expect(parse("slugs=api")).toBeNull();
  });

  test("requires monitor slugs, and only slugs", () => {
    for (const slugs of [
      "",
      ",",
      "api/../../v1/status",
      "api?unlock=x",
      "api#frag",
      "api%2Fhistory",
      "http://169.254.169.254/",
      "api b",
      "a".repeat(81),
      "api\n",
      "@evil.example",
    ]) {
      expect(parse(`slugs=${encodeURIComponent(slugs)}&tz=UTC`)).toBeNull();
    }
    expect(parse("tz=UTC")).toBeNull();
  });

  test("refuses an over-long list instead of truncating it", () => {
    const list = (n: number) => Array.from({ length: n }, (_, i) => `m${i}`).join(",");
    expect(parse(`slugs=${list(MAX_HISTORY_SLUGS)}&tz=UTC`)?.slugs.length).toBe(MAX_HISTORY_SLUGS);
    expect(parse(`slugs=${list(MAX_HISTORY_SLUGS + 1)}&tz=UTC`)).toBeNull();
  });

  test("refuses a workspace or page that is not a slug", () => {
    expect(parse("slugs=api&tz=UTC&workspace=a/b")).toBeNull();
    expect(parse("slugs=api&tz=UTC&page=..")).toBeNull();
    expect(parse(`slugs=api&tz=UTC&page=${"a".repeat(81)}`)).toBeNull();
    expect(parse("slugs=api&tz=UTC&workspace=&page=")).toEqual({
      workspace: undefined,
      page: undefined,
      tz: "UTC",
      slugs: ["api"],
    });
  });

  test("carries nothing that could choose the upstream", () => {
    const parsed = parse(
      "slugs=api&tz=UTC&host=evil.example&unlock=t&url=http://evil.example&days=9999",
    );
    expect(Object.keys(parsed ?? {}).sort()).toEqual(["page", "slugs", "tz", "workspace"]);
  });
});
