import { describe, expect, test } from "bun:test";
import { buildCsp, isHttpsRequest, newNonce } from "./csp";

function directives(csp: string): Map<string, string> {
  return new Map(
    csp.split("; ").map((d) => {
      const space = d.indexOf(" ");
      return space === -1 ? [d, ""] : [d.slice(0, space), d.slice(space + 1)];
    }),
  );
}

describe("buildCsp", () => {
  test("production over https", () => {
    const csp = directives(buildCsp({ nonce: "abc", https: true, mode: "production" }));
    expect(csp.get("default-src")).toBe("'self'");
    expect(csp.get("script-src")).toBe("'self' 'nonce-abc' 'strict-dynamic'");
    expect(csp.get("connect-src")).toBe("'self'");
    expect(csp.get("img-src")).toBe("'self' data: https:");
    expect(csp.get("frame-ancestors")).toBe("'none'");
    expect(csp.get("form-action")).toBe("'self'");
    expect(csp.get("base-uri")).toBe("'none'");
    expect(csp.get("object-src")).toBe("'none'");
    expect(csp.has("upgrade-insecure-requests")).toBe(true);
  });

  test("the browser may connect to this origin only, whatever the API URL is", () => {
    const before = process.env.NEXT_PUBLIC_API_URL;
    process.env.NEXT_PUBLIC_API_URL = "https://api.example.com";
    try {
      for (const mode of ["production", "test"]) {
        const csp = buildCsp({ nonce: "n", https: true, mode });
        expect(directives(csp).get("connect-src")).toBe("'self'");
        expect(csp).not.toContain("api.example.com");
      }
    } finally {
      if (before === undefined) delete process.env.NEXT_PUBLIC_API_URL;
      else process.env.NEXT_PUBLIC_API_URL = before;
    }
  });

  test("the nonce is in script-src and never in style-src", () => {
    const csp = directives(buildCsp({ nonce: "abc", https: true, mode: "production" }));
    expect(csp.get("style-src")).toBe("'self' 'unsafe-inline'");
    expect(csp.get("script-src")).not.toContain("unsafe-inline");
    expect(csp.get("script-src")).not.toContain("unsafe-eval");
  });

  test("plain http allows http images and does not upgrade", () => {
    const csp = directives(buildCsp({ nonce: "abc", https: false, mode: "production" }));
    expect(csp.get("img-src")).toBe("'self' data: https: http:");
    expect(csp.has("upgrade-insecure-requests")).toBe(false);
  });

  test("development adds eval and the HMR socket, nothing else", () => {
    const csp = directives(buildCsp({ nonce: "abc", https: true, mode: "development" }));
    expect(csp.get("script-src")).toBe("'self' 'nonce-abc' 'strict-dynamic' 'unsafe-eval'");
    expect(csp.get("connect-src")).toBe("'self' ws:");
    expect(csp.has("upgrade-insecure-requests")).toBe(false);
  });
});

describe("isHttpsRequest", () => {
  test("the forwarded protocol wins, first hop only", () => {
    expect(isHttpsRequest("http:", "https")).toBe(true);
    expect(isHttpsRequest("http:", "HTTPS, http")).toBe(true);
    expect(isHttpsRequest("https:", "http")).toBe(false);
    expect(isHttpsRequest("https:", "http, https")).toBe(false);
  });

  test("falls back to the request protocol", () => {
    expect(isHttpsRequest("https:", null)).toBe(true);
    expect(isHttpsRequest("http:", null)).toBe(false);
  });
});

test("newNonce is fresh and header-safe", () => {
  const a = newNonce();
  expect(a).not.toBe(newNonce());
  expect(a).toMatch(/^[A-Za-z0-9+/=]{16,}$/);
});
