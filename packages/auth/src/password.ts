import { randomBytes, type ScryptOptions, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: ScryptOptions,
) => Promise<Buffer>;

type ScryptParams = { N: number; r: number; p: number };

const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
// Hash format: scrypt$N=<n>$r=<r>$p=<p>$<salt-base64>$<hash-base64>
// N/r/p are stored so the cost can change without breaking old hashes.
const USER_PARAMS: ScryptParams = { N: 2 ** 15, r: 8, p: 1 };
// Verified on the public unlock endpoint, so it stays cheap.
const PAGE_PARAMS: ScryptParams = { N: 2 ** 14, r: 8, p: 1 };

// Stored params come from the database; these stop a planted row from costing ~GBs per verify.
const MIN_N = 2 ** 10;
const MAX_N = 2 ** 17;
const MAX_R = 16;
const MAX_P = 4;
const MAX_KEY_LENGTH = 128;

function scryptOptions({ N, r, p }: ScryptParams): ScryptOptions {
  // Node's default maxmem (32 MiB) rejects N=2^15, r=8, which needs just over that.
  return { N, r, p, maxmem: 256 * N * r };
}

async function hashWith(plain: string, params: ScryptParams): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const hash = await scrypt(plain, salt, KEY_LENGTH, scryptOptions(params));
  return [
    "scrypt",
    `N=${params.N}`,
    `r=${params.r}`,
    `p=${params.p}`,
    salt.toString("base64"),
    hash.toString("base64"),
  ].join("$");
}

function intParam(part: string | undefined, key: string): number | null {
  const match = new RegExp(`^${key}=([1-9][0-9]{0,6})$`).exec(part ?? "");
  return match?.[1] ? Number(match[1]) : null;
}

function parseStored(stored: string): (ScryptParams & { salt: Buffer; hash: Buffer }) | null {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return null;
  const N = intParam(parts[1], "N");
  const r = intParam(parts[2], "r");
  const p = intParam(parts[3], "p");
  if (N === null || r === null || p === null) return null;
  if (N < MIN_N || N > MAX_N || (N & (N - 1)) !== 0) return null;
  if (r > MAX_R || p > MAX_P) return null;
  const salt = Buffer.from(parts[4] ?? "", "base64");
  const hash = Buffer.from(parts[5] ?? "", "base64");
  if (salt.length === 0 || hash.length === 0 || hash.length > MAX_KEY_LENGTH) return null;
  return { N, r, p, salt, hash };
}

/** User account passwords. */
export function hashPassword(plain: string): Promise<string> {
  return hashWith(plain, USER_PARAMS);
}

/** Status-page passwords. */
export function hashPagePassword(plain: string): Promise<string> {
  return hashWith(plain, PAGE_PARAMS);
}

export async function verifyPassword(stored: string, plain: string): Promise<boolean> {
  const parsed = parseStored(stored);
  if (!parsed) return false;
  const actual = await scrypt(plain, parsed.salt, parsed.hash.length, scryptOptions(parsed));
  return timingSafeEqual(actual, parsed.hash);
}

/** True when a user hash was made at a lower cost than `hashPassword` uses now. */
export function needsRehash(stored: string): boolean {
  const parsed = parseStored(stored);
  if (!parsed) return false;
  return parsed.N < USER_PARAMS.N || parsed.r < USER_PARAMS.r || parsed.p < USER_PARAMS.p;
}
