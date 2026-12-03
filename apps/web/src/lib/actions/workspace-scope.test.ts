import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * The JWT carries the workspace and role from sign-in, so an action reading
 * them writes into whatever workspace the user was in when they logged in —
 * not the one they switched to. Guards in ~/lib/workspace re-read both from
 * workspace_members; this keeps the old pattern from creeping back.
 *
 * A text scan is a tripwire, not proof: a file can call the guard and still
 * forget the workspace predicate on a query.
 */
const SRC = join(import.meta.dir, "..", "..");
const FORBIDDEN = ["session.user.workspaceId", "session.user.role"];
// The guard itself: the one place that may read the sign-in workspace.
const ALLOWED = new Set(["lib/workspace.ts"]);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

// Prose that names the old pattern is fine; only code counts.
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const files = [...sources(join(SRC, "lib")), ...sources(join(SRC, "app", "(dashboard)"))].map(
  (path) => ({ name: relative(SRC, path), source: withoutComments(readFileSync(path, "utf8")) }),
);

/** The argument text of every `logAudit({ ... })` call, by brace matching. */
function auditCalls(source: string): string[] {
  const calls: string[] = [];
  const marker = "logAudit({";
  for (let at = source.indexOf(marker); at !== -1; at = source.indexOf(marker, at + 1)) {
    let depth = 0;
    let end = at + marker.length - 1;
    for (; end < source.length; end++) {
      if (source[end] === "{") depth++;
      else if (source[end] === "}" && --depth === 0) break;
    }
    calls.push(source.slice(at, end + 1));
  }
  return calls;
}

describe("dashboard code scopes to the current workspace", () => {
  it("finds the sources", () => {
    expect(files.filter((f) => f.name.startsWith("lib/actions/")).length).toBeGreaterThan(5);
    expect(files.filter((f) => f.name.endsWith("page.tsx")).length).toBeGreaterThan(5);
  });

  for (const { name, source } of files) {
    if (ALLOWED.has(name)) continue;

    it(`${name} reads the workspace from the session guard`, () => {
      for (const pattern of FORBIDDEN) {
        expect(source).not.toContain(pattern);
      }
    });

    const calls = auditCalls(source);
    if (calls.length === 0) continue;
    it(`${name} passes the workspace and actor to every logAudit call`, () => {
      for (const call of calls) {
        expect(call).toMatch(/\bworkspaceId\b/);
        expect(call).toMatch(/\bactor\b/);
      }
    });
  }
});
