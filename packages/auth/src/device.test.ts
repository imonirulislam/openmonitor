/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import {
  cookieValue,
  DEVICE_MAX_AGE_SECONDS,
  deviceCookieName,
  issueDeviceToken,
  readDeviceToken,
  trustedDevice,
} from "./device";

const SECRET = "test-secret-0123456789abcdef0123456789abcdef";
const USER = "6f1c2e7a-1b2c-4d3e-8f90-0123456789ab";
const NOW = 1_800_000_000_000;

const user = (
  over: Partial<{ id: string; isActive: boolean; sessionsValidAfter: Date | null }>,
) => ({
  id: USER,
  isActive: true,
  sessionsValidAfter: null,
  ...over,
});

describe("device token", () => {
  test("reads back what it issued", () => {
    const device = readDeviceToken(issueDeviceToken(USER, SECRET, NOW), SECRET, NOW + 1000);
    expect(device?.userId).toBe(USER);
    expect(device?.issuedAt).toBe(NOW);
    expect(device?.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  test("every token names a different device", () => {
    const a = readDeviceToken(issueDeviceToken(USER, SECRET, NOW), SECRET, NOW);
    const b = readDeviceToken(issueDeviceToken(USER, SECRET, NOW), SECRET, NOW);
    expect(a?.id).not.toBe(b?.id);
  });

  test("refuses a token signed with another secret", () => {
    expect(readDeviceToken(issueDeviceToken(USER, `${SECRET}x`, NOW), SECRET, NOW)).toBeNull();
  });

  test("refuses any edit to the signed part", () => {
    const token = issueDeviceToken(USER, SECRET, NOW);
    const [v, , issued, id, sig] = token.split(".");
    const other = "00000000-0000-4000-8000-000000000000";
    expect(readDeviceToken([v, other, issued, id, sig].join("."), SECRET, NOW)).toBeNull();
    expect(readDeviceToken([v, USER, String(NOW + 1), id, sig].join("."), SECRET, NOW)).toBeNull();
    expect(readDeviceToken(`${token.slice(0, -1)}A`, SECRET, NOW)).toBeNull();
  });

  test("refuses malformed, oversized, future and expired tokens", () => {
    for (const bad of [null, undefined, "", "v1", "v2.a.b.c.d", "v1.a.b.c", "x".repeat(300)]) {
      expect(readDeviceToken(bad, SECRET, NOW)).toBeNull();
    }
    expect(readDeviceToken(issueDeviceToken(USER, SECRET, NOW + 1), SECRET, NOW)).toBeNull();
    const old = issueDeviceToken(USER, SECRET, NOW);
    expect(readDeviceToken(old, SECRET, NOW + DEVICE_MAX_AGE_SECONDS * 1000)).not.toBeNull();
    expect(readDeviceToken(old, SECRET, NOW + DEVICE_MAX_AGE_SECONDS * 1000 + 1)).toBeNull();
  });
});

describe("trustedDevice", () => {
  const device = { userId: USER, issuedAt: NOW, id: "d" };

  test("trusts the account's own device", () => {
    expect(trustedDevice(device, user({}))).toBe(device);
    expect(trustedDevice(device, user({ sessionsValidAfter: new Date(NOW) }))).toBe(device);
  });

  test("does not carry over to another account", () => {
    expect(trustedDevice(device, user({ id: "00000000-0000-4000-8000-000000000000" }))).toBeNull();
    expect(trustedDevice(device, undefined)).toBeNull();
    expect(trustedDevice(null, user({}))).toBeNull();
  });

  test("ends with a deactivation or anything that signs sessions out", () => {
    expect(trustedDevice(device, user({ isActive: false }))).toBeNull();
    expect(trustedDevice(device, user({ sessionsValidAfter: new Date(NOW + 1) }))).toBeNull();
  });
});

describe("cookie", () => {
  test("the name is __Host- over https", () => {
    expect(deviceCookieName(true)).toBe("__Host-openmonitor_device");
    expect(deviceCookieName(false)).toBe("openmonitor_device");
  });

  test("cookieValue matches the whole name only", () => {
    const header = "xopenmonitor_device=nope; openmonitor_device=v1.a.b.c.d; other=1";
    expect(cookieValue(header, "openmonitor_device")).toBe("v1.a.b.c.d");
    expect(cookieValue("openmonitor_device_x=1", "openmonitor_device")).toBeNull();
    expect(cookieValue(null, "openmonitor_device")).toBeNull();
  });
});
