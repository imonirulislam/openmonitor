import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../env";

const TTL_MS = 24 * 60 * 60 * 1000; // 24h. Visitor re-auths once per day.

/**
 * Mint an HMAC-signed unlock token for a specific status page. The token is
 * `<pageId>.<expiresAt>.<sig>` so the API can verify expiry without keeping
 * server-side state. `pageId` and `expiresAt` go through HMAC together so the
 * signature can't be reused across pages or extended. The password hash is
 * signed too, so changing or clearing the password revokes every token.
 */
export function mintUnlockToken(pageId: string, passwordHash: string): string {
  const expiresAt = Date.now() + TTL_MS;
  const sig = sign(`${pageId}.${expiresAt}`, passwordHash);
  return `${pageId}.${expiresAt}.${sig}`;
}

/** Returns true iff token is well-formed, unexpired, and bound to pageId and its password. */
export function verifyUnlockToken(token: string, pageId: string, passwordHash: string): boolean {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [tokenPageId, expStr, sig] = parts;
  if (!tokenPageId || !expStr || !sig) return false;
  if (tokenPageId !== pageId) return false;
  if (!/^\d{1,15}$/.test(expStr)) return false;
  if (Number(expStr) < Date.now()) return false;

  const expected = sign(`${tokenPageId}.${expStr}`, passwordHash);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function sign(payload: string, passwordHash: string): string {
  return createHmac("sha256", env.PAGE_UNLOCK_SECRET)
    .update(payload)
    .update("\0")
    .update(passwordHash)
    .digest("hex");
}
