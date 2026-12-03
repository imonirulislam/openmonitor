import path from "node:path";
import { config as loadEnv } from "dotenv";
import type { NextConfig } from "next";

// Load workspace-root .env so monorepo apps share a single env file.
loadEnv({ path: path.resolve(import.meta.dirname, "../../.env") });

const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "X-Frame-Options", value: "DENY" },
];

// Opt-in: on a shared root domain it would pin every sibling host to HTTPS for two years.
const HSTS = ["1", "true", "yes", "on"].includes(
  (process.env.HSTS_INCLUDE_SUBDOMAINS ?? "").trim().toLowerCase(),
)
  ? "max-age=63072000; includeSubDomains"
  : "max-age=63072000";

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: [
    "@openmonitor/ui",
    "@openmonitor/auth",
    "@openmonitor/db",
    "@openmonitor/clickhouse",
    "@openmonitor/validators",
  ],
  experimental: {
    serverActions: { bodySizeLimit: "1mb" },
    // Barrel imports rewritten to direct ones; keeps recharts out of routes
    // that don't chart anything.
    optimizePackageImports: ["@openmonitor/ui"],
  },
  // See apps/marketing/next.config.ts — traced files live above this app.
  outputFileTracingRoot: path.resolve(import.meta.dirname, "../.."),
  // The app used to live under /dashboard, which read as
  // dashboard.example.com/dashboard/monitors. Routes are at the root now;
  // keep the old paths working for anything already bookmarked.
  async redirects() {
    return [
      { source: "/dashboard", destination: "/", permanent: true },
      { source: "/dashboard/:path*", destination: "/:path*", permanent: true },
    ];
  },
  // The page CSP is per request and set in src/middleware.ts, which skips /api/auth/.
  // Auth.js still serves its own error and signout pages there, styled by an inline <style>.
  async headers() {
    const rules = [
      { source: "/(.*)", headers: SECURITY_HEADERS },
      {
        source: "/api/auth/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value:
              "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
          },
        ],
      },
    ];
    if (process.env.NODE_ENV !== "production") return rules;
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
