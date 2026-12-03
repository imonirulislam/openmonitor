/// <reference types="bun" />

import { describe, expect, test } from "bun:test";
import { scryptSync } from "node:crypto";
import { hashPagePassword, hashPassword, needsRehash, verifyPassword } from "./password";

function stored(plain: string, N: number, r = 8, p = 1): string {
  const salt = Buffer.from("0123456789abcdef");
  const hash = scryptSync(plain, salt, 64, { N, r, p, maxmem: 256 * N * r });
  return [
    "scrypt",
    `N=${N}`,
    `r=${r}`,
    `p=${p}`,
    salt.toString("base64"),
    hash.toString("base64"),
  ].join("$");
}

const withParams = (n: string, r: string, p: string) => {
  const parts = stored("hunter2", 2 ** 14).split("$");
  return ["scrypt", n, r, p, parts[4], parts[5]].join("$");
};

describe("verifyPassword", () => {
  test("verifies a legacy N=16384 hash", async () => {
    const legacy = stored("hunter2", 16384);
    expect(await verifyPassword(legacy, "hunter2")).toBe(true);
    expect(await verifyPassword(legacy, "hunter3")).toBe(false);
  });

  test("verifies a new hash at the user cost", async () => {
    const hash = await hashPassword("hunter2");
    expect(hash.startsWith("scrypt$N=32768$r=8$p=1$")).toBe(true);
    expect(await verifyPassword(hash, "hunter2")).toBe(true);
    expect(await verifyPassword(hash, "hunter3")).toBe(false);
  });

  test("uses the stored parameters, not the current ones", async () => {
    expect(await verifyPassword(stored("hunter2", 2 ** 12, 4, 2), "hunter2")).toBe(true);
    const relabelled = stored("hunter2", 2 ** 14).replace("N=16384", "N=32768");
    expect(await verifyPassword(relabelled, "hunter2")).toBe(false);
  });

  test("refuses out-of-bound or malformed parameters without hashing", async () => {
    for (const bad of [
      withParams("N=512", "r=8", "p=1"),
      withParams("N=262144", "r=8", "p=1"),
      withParams("N=16385", "r=8", "p=1"),
      withParams("N=0", "r=8", "p=1"),
      withParams("N=16384", "r=0", "p=1"),
      withParams("N=16384", "r=17", "p=1"),
      withParams("N=16384", "r=8", "p=0"),
      withParams("N=16384", "r=8", "p=5"),
      withParams("N=1e4", "r=8", "p=1"),
      withParams("n=16384", "r=8", "p=1"),
      "scrypt$N=16384$r=8$p=1$$",
      "argon2$whatever",
      "",
    ]) {
      expect(await verifyPassword(bad, "hunter2")).toBe(false);
    }
  });
});

describe("hashPagePassword", () => {
  test("stays at the cheaper cost and verifies", async () => {
    const hash = await hashPagePassword("open sesame");
    expect(hash.startsWith("scrypt$N=16384$r=8$p=1$")).toBe(true);
    expect(await verifyPassword(hash, "open sesame")).toBe(true);
  });
});

describe("needsRehash", () => {
  test("is true below the user cost only", async () => {
    expect(needsRehash(stored("hunter2", 16384))).toBe(true);
    expect(needsRehash(stored("hunter2", 2 ** 15, 4))).toBe(true);
    expect(needsRehash(await hashPassword("hunter2"))).toBe(false);
    expect(needsRehash(stored("hunter2", 2 ** 16))).toBe(false);
    expect(needsRehash("not a hash")).toBe(false);
  });
});
