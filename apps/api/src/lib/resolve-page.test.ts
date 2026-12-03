import { describe, expect, test } from "bun:test";

// env.ts validates at import, so these must be set before the dynamic import.
process.env.DATABASE_URL ??= "postgresql://user:pass@localhost:5432/db";
process.env.PROBE_API_KEY ??= "x".repeat(32);
process.env.PAGE_UNLOCK_SECRET ??= "y".repeat(32);
process.env.STATUS_PAGE_ROOT_DOMAIN = "openmonitor.app";

const { pageSlugFromHost } = await import("./resolve-page");

describe("pageSlugFromHost", () => {
  test("reads a page subdomain", () => {
    expect(pageSlugFromHost("acme.openmonitor.app")).toBe("acme");
    expect(pageSlugFromHost("ACME.OpenMonitor.App")).toBe("acme");
    expect(pageSlugFromHost("acme.openmonitor.app:3000")).toBe("acme");
    expect(pageSlugFromHost("acme.openmonitor.app.")).toBe("acme");
    expect(pageSlugFromHost("acme.openmonitor.app.:443")).toBe("acme");
  });

  // Regression: reading status.openmonitor.app as a page slug 404'd the real page.
  test.each(["status", "www", "dashboard", "app", "api", "mail", "admin", "clickhouse"])(
    "treats the reserved label %s as infrastructure, not a page",
    (label) => {
      expect(pageSlugFromHost(`${label}.openmonitor.app`)).toBeNull();
    },
  );

  test("ignores the apex and anything outside the root domain", () => {
    expect(pageSlugFromHost("openmonitor.app")).toBeNull();
    expect(pageSlugFromHost("acme.example.com")).toBeNull();
    expect(pageSlugFromHost("notopenmonitor.app")).toBeNull();
  });

  test("only the first label counts", () => {
    expect(pageSlugFromHost("a.b.openmonitor.app")).toBeNull();
  });

  test("undefined host", () => {
    expect(pageSlugFromHost(undefined)).toBeNull();
  });
});

const { PgDialect } = await import("drizzle-orm/pg-core");
const { resolveStatusPage } = await import("./resolve-page");

type Row = { slug: string; workspaceSlug: string; customDomain: string | null };

const ROWS: Row[] = [
  { slug: "acme", workspaceSlug: "acme-inc", customDomain: "status.acme.com" },
  { slug: "globex", workspaceSlug: "globex-corp", customDomain: null },
  // Rows a tenant could have written before the write-side check existed.
  { slug: "mallory", workspaceSlug: "mallory-llc", customDomain: "globex.openmonitor.app" },
  { slug: "mallory2", workspaceSlug: "mallory-llc", customDomain: "openmonitor.app" },
  { slug: "default", workspaceSlug: "self-host", customDomain: null },
];

/** Stands in for the database: answers a lookup from the bound parameters of its WHERE. */
function fakeConn() {
  const dialect = new PgDialect();
  const queries: string[] = [];
  const builder = () => ({
    from: () => builder(),
    innerJoin: () => builder(),
    where: (cond: Parameters<typeof dialect.sqlToQuery>[0]) => ({
      limit: async () => {
        const { sql, params } = dialect.sqlToQuery(cond);
        queries.push(sql);
        const found = ROWS.filter((r) => {
          if (sql.includes('"custom_domain"')) return r.customDomain === params[0];
          if (sql.includes('"workspaces"."slug"')) {
            return r.workspaceSlug === params[0] && r.slug === params[1];
          }
          return r.slug === params[0];
        });
        return found.map((r) => ({ id: r.slug, slug: r.slug, workspaceSlug: r.workspaceSlug }));
      },
    }),
  });
  const conn = { select: () => builder() } as unknown as Parameters<typeof resolveStatusPage>[0];
  return { conn, queries };
}

describe("resolveStatusPage", () => {
  test("a custom domain resolves its page, case-insensitively and with a port", async () => {
    const { conn } = fakeConn();
    expect((await resolveStatusPage(conn, undefined, undefined, "Status.Acme.com:443"))?.slug).toBe(
      "acme",
    );
  });

  test("a subdomain resolves its page", async () => {
    const { conn } = fakeConn();
    expect(
      (await resolveStatusPage(conn, undefined, undefined, "globex.openmonitor.app"))?.slug,
    ).toBe("globex");
  });

  test("a custom_domain row under the root domain never wins", async () => {
    const { conn, queries } = fakeConn();
    expect(
      (await resolveStatusPage(conn, undefined, undefined, "GLOBEX.openmonitor.app:443"))?.slug,
    ).toBe("globex");
    expect((await resolveStatusPage(conn, undefined, undefined, "openmonitor.app"))?.slug).toBe(
      "default",
    );
    expect(
      (await resolveStatusPage(conn, undefined, undefined, "status.openmonitor.app"))?.slug,
    ).toBe("default");
    expect(queries.some((q) => q.includes('"custom_domain"'))).toBe(false);
  });

  test("a host that names a page refuses another tenant's slugs", async () => {
    const { conn } = fakeConn();
    for (const host of ["status.acme.com", "acme.openmonitor.app", "acme.openmonitor.app."]) {
      expect(await resolveStatusPage(conn, "globex-corp", "globex", host)).toBeNull();
      expect(await resolveStatusPage(conn, undefined, "globex", host)).toBeNull();
      expect(await resolveStatusPage(conn, "globex-corp", "acme", host)).toBeNull();
      expect(await resolveStatusPage(conn, "globex-corp", undefined, host)).toBeNull();
      expect((await resolveStatusPage(conn, "acme-inc", "acme", host))?.slug).toBe("acme");
      expect((await resolveStatusPage(conn, undefined, "acme", host))?.slug).toBe("acme");
    }
  });

  test("a subdomain with no page does not fall through to path routing", async () => {
    const { conn } = fakeConn();
    expect(
      await resolveStatusPage(conn, "globex-corp", "globex", "nobody.openmonitor.app"),
    ).toBeNull();
  });

  test("path routing still works on the deployment's own host", async () => {
    const { conn } = fakeConn();
    for (const host of ["localhost:5003", "status.openmonitor.app", "status.selfhost.example"]) {
      expect((await resolveStatusPage(conn, "globex-corp", "globex", host))?.slug).toBe("globex");
      expect((await resolveStatusPage(conn, undefined, "acme", host))?.slug).toBe("acme");
      expect((await resolveStatusPage(conn, undefined, undefined, host))?.slug).toBe("default");
    }
    expect(await resolveStatusPage(conn, "globex-corp", "acme", "localhost:5003")).toBeNull();
  });
});
