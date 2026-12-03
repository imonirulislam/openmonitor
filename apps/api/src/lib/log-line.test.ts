import { describe, expect, test } from "bun:test";
import { redactLogLine } from "./log-line";

describe("redactLogLine", () => {
  test("drops the heartbeat token", () => {
    expect(redactLogLine("<-- GET /v1/heartbeats/hb_AbC123-secret_token")).toBe(
      "<-- GET /v1/heartbeats/[redacted]",
    );
    expect(redactLogLine("--> POST /v1/heartbeats/tok3n/ 200 4ms")).toBe(
      "--> POST /v1/heartbeats/[redacted]/ 200 4ms",
    );
    expect(redactLogLine("<-- GET /V1/Heartbeats/tok3n?x=1")).toBe(
      "<-- GET /V1/Heartbeats/[redacted]",
    );
  });

  test("drops the query string and keeps status and timing", () => {
    expect(
      redactLogLine("--> GET /v1/status?host=acme.example.com&unlock=id.123.sig 200 12ms"),
    ).toBe("--> GET /v1/status 200 12ms");
    expect(redactLogLine("<-- GET /v1/monitors/history?slugs=a,b&unlock=t?x")).toBe(
      "<-- GET /v1/monitors/history",
    );
  });

  test("leaves other lines alone", () => {
    expect(redactLogLine("<-- GET /v1/status")).toBe("<-- GET /v1/status");
    expect(redactLogLine("--> GET /health 200 1ms")).toBe("--> GET /health 200 1ms");
  });
});
