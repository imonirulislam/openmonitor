import path from "node:path";
import type { NextConfig } from "next";

/**
 * No dotenv loading and no DATABASE_URL. The marketing site talks to nothing —
 * it's static pages plus links — so it stays deployable when everything else is
 * down, which is the one job a marketing site has during an incident.
 */
const IS_DEV = process.env.NODE_ENV !== "production";

// Static on purpose: a nonce needs middleware, which would make every page dynamic.
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${IS_DEV ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src 'self'${IS_DEV ? " ws:" : ""}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: CSP },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "X-Frame-Options", value: "DENY" },
];

// Opt-in: from the apex it would pin every tenant subdomain to HTTPS for two years.
const HSTS = ["1", "true", "yes", "on"].includes(
  (process.env.HSTS_INCLUDE_SUBDOMAINS ?? "").trim().toLowerCase(),
)
  ? "max-age=63072000; includeSubDomains"
  : "max-age=63072000";

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  experimental: { optimizePackageImports: ["@openmonitor/ui"] },
  transpilePackages: ["@openmonitor/ui"],
  // Traced server files resolve into the workspace-root node_modules, above
  // this app. Without this the trace paths are relative to apps/marketing, and
  // `vercel deploy --prebuilt` fails on the ones that escape it: "Please ensure
  // project dependencies have been installed".
  outputFileTracingRoot: path.resolve(import.meta.dirname, "../.."),
  async headers() {
    const rules = [{ source: "/(.*)", headers: SECURITY_HEADERS }];
    if (IS_DEV) return rules;
    return [
      ...rules,
      {
        source: "/(.*)",
        has: [{ type: "header" as const, key: "x-forwarded-proto", value: "https" }],
        headers: [{ key: "Strict-Transport-Security", value: HSTS }],
      },
    ];
  },
};

export default config;
