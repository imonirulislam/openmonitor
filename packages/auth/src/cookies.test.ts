/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { cookieConfig, SESSION_COOKIE_PATTERN, secureCookies } from "./cookies";

describe("secureCookies", () => {
  test("follows the scheme of AUTH_URL", () => {
    expect(secureCookies({ AUTH_URL: "https://app.example.com" })).toBe(true);
    expect(secureCookies({ AUTH_URL: "HTTPS://app.example.com" })).toBe(true);
    expect(secureCookies({ AUTH_URL: "http://localhost:5001" })).toBe(false);
  });

  test("falls back to NEXTAUTH_URL", () => {
    expect(secureCookies({ NEXTAUTH_URL: "https://app.example.com" })).toBe(true);
    expect(secureCookies({ NEXTAUTH_URL: "http://localhost:5001" })).toBe(false);
  });

  test("an http AUTH_URL wins over VERCEL", () => {
    expect(secureCookies({ AUTH_URL: "http://localhost:5001", VERCEL: "1" })).toBe(false);
  });

  test("with no URL, only Vercel is assumed to be https", () => {
    expect(secureCookies({ VERCEL: "1" })).toBe(true);
    expect(secureCookies({ VERCEL: "0" })).toBe(false);
    expect(secureCookies({})).toBe(false);
  });

  test("ignores NODE_ENV", () => {
    expect(secureCookies({ NODE_ENV: "production" })).toBe(false);
  });
});

describe("cookieConfig", () => {
  test("uses __Host- names with no domain when secure", () => {
    const config = cookieConfig(true);
    expect(config.useSecureCookies).toBe(true);
    for (const cookie of [config.cookies?.sessionToken, config.cookies?.callbackUrl]) {
      expect(cookie?.name?.startsWith("__Host-")).toBe(true);
      expect(cookie?.options).toEqual({ httpOnly: true, sameSite: "lax", path: "/", secure: true });
    }
    expect(SESSION_COOKIE_PATTERN.test(config.cookies?.sessionToken?.name ?? "")).toBe(true);
  });

  test("leaves the Auth.js defaults alone over http", () => {
    expect(cookieConfig(false)).toEqual({});
  });
});

describe("SESSION_COOKIE_PATTERN", () => {
  test("matches every prefix and chunk, and nothing else", () => {
    for (const name of [
      "authjs.session-token",
      "__Secure-authjs.session-token",
      "__Host-authjs.session-token",
      "__Host-authjs.session-token.0",
      "authjs.session-token.12",
    ]) {
      expect(SESSION_COOKIE_PATTERN.test(name)).toBe(true);
    }
    for (const name of ["authjs.csrf-token", "authjs.session-token.x", "xauthjs.session-token"]) {
      expect(SESSION_COOKIE_PATTERN.test(name)).toBe(false);
    }
  });
});
