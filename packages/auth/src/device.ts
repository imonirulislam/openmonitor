import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * A browser that has signed in to an account before, per OWASP's device cookies.
 * It skips the per-email login ceiling, which anyone who knows an email can fill.
 */
export type Device = { userId: string; issuedAt: number; id: string };

export const DEVICE_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;
const TOKEN_MAX_LENGTH = 256;

export function deviceCookieName(secure: boolean): string {
  return secure ? "__Host-openmonitor_device" : "openmonitor_device";
}

function sign(payload: string, secret: string): string {
  const key = createHmac("sha256", secret).update("openmonitor device cookie v1").digest();
  return createHmac("sha256", key).update(payload).digest("base64url");
}

export function issueDeviceToken(userId: string, secret: string, now = Date.now()): string {
  const payload = `v1.${userId}.${now}.${randomBytes(16).toString("base64url")}`;
  return `${payload}.${sign(payload, secret)}`;
}

export function readDeviceToken(
  token: string | null | undefined,
  secret: string,
  now = Date.now(),
): Device | null {
  if (!token || token.length > TOKEN_MAX_LENGTH) return null;
  const parts = token.split(".");
  if (parts.length !== 5 || parts[0] !== "v1") return null;
  const [, userId, issued, id, signature] = parts as [string, string, string, string, string];

  const expected = Buffer.from(sign(parts.slice(0, 4).join("."), secret));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  const issuedAt = Number(issued);
  if (!Number.isSafeInteger(issuedAt) || issuedAt > now) return null;
  if (now - issuedAt > DEVICE_MAX_AGE_SECONDS * 1000) return null;
  return { userId, issuedAt, id };
}

/** The device, if it belongs to this user and nothing has signed the user's sessions out since. */
export function trustedDevice(
  device: Device | null,
  user: { id: string; isActive: boolean; sessionsValidAfter: Date | null } | undefined,
): Device | null {
  if (!device || !user?.isActive || device.userId !== user.id) return null;
  if (user.sessionsValidAfter && device.issuedAt < user.sessionsValidAfter.getTime()) return null;
  return device;
}

export function cookieValue(header: string | null, name: string): string | null {
  for (const pair of header?.split(";") ?? []) {
    const eq = pair.indexOf("=");
    if (eq > 0 && pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}
