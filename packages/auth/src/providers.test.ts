/// <reference types="bun" />
import { afterEach, describe, expect, test } from "bun:test";
import { clientIpFromHeaders } from "./providers";

const saved = { VERCEL: process.env.VERCEL, FLY_APP_NAME: process.env.FLY_APP_NAME };

function setPlatform(env: { VERCEL?: string; FLY_APP_NAME?: string }) {
  delete process.env.VERCEL;
  delete process.env.FLY_APP_NAME;
  Object.assign(process.env, env);
}

afterEach(() => {
  setPlatform({});
  if (saved.VERCEL) process.env.VERCEL = saved.VERCEL;
  if (saved.FLY_APP_NAME) process.env.FLY_APP_NAME = saved.FLY_APP_NAME;
});

const forged = new Headers({
  "x-vercel-forwarded-for": "198.51.100.1",
  "fly-client-ip": "198.51.100.2",
  "x-forwarded-for": "198.51.100.3, 203.0.113.9",
});

describe("clientIpFromHeaders", () => {
  test("ignores the Vercel and Fly headers off those platforms", () => {
    setPlatform({});
    expect(clientIpFromHeaders(forged)).toBe("203.0.113.9");
  });

  test("reads only the Vercel header on Vercel", () => {
    setPlatform({ VERCEL: "1" });
    expect(clientIpFromHeaders(forged)).toBe("198.51.100.1");
    expect(clientIpFromHeaders(new Headers({ "fly-client-ip": "198.51.100.2" }))).toBe("unknown");
  });

  test("reads only the Fly header on Fly", () => {
    setPlatform({ FLY_APP_NAME: "web" });
    expect(clientIpFromHeaders(forged)).toBe("198.51.100.2");
    expect(clientIpFromHeaders(new Headers({ "x-vercel-forwarded-for": "198.51.100.1" }))).toBe(
      "unknown",
    );
  });

  test("falls back to one shared bucket for a malformed or missing address", () => {
    setPlatform({});
    expect(clientIpFromHeaders(new Headers({ "x-forwarded-for": "1.2.3.4, <script>" }))).toBe(
      "unknown",
    );
    expect(clientIpFromHeaders(new Headers())).toBe("unknown");
  });
});
