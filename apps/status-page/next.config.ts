import path from "node:path";
import { config as loadEnv } from "dotenv";
import type { NextConfig } from "next";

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

// Paths src/middleware.ts skips: a 404 rendered at one of them would otherwise carry no policy.
const UNMATCHED_CSP = [
  {
    key: "Content-Security-Policy",
    value: "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  },
];

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ["@openmonitor/ui", "@openmonitor/api-client", "@openmonitor/validators"],
  // Rewrites barrel imports to direct ones, so pulling Card out of the ui
  // package stops dragging recharts in with it.
  experimental: { optimizePackageImports: ["@openmonitor/ui"] },
  // See apps/marketing/next.config.ts — traced files live above this app.
  outputFileTracingRoot: path.resolve(import.meta.dirname, "../.."),
  // The CSP is per request and set in src/middleware.ts.
  async headers() {
    const rules = [
      { source: "/(.*)", headers: SECURITY_HEADERS },
      { source: "/_next/static/(.*)", headers: UNMATCHED_CSP },
      { source: "/(favicon\\.ico|icon\\.svg)", headers: UNMATCHED_CSP },
      { source: "/(.*\\.(?:woff2?|ttf|otf))", headers: UNMATCHED_CSP },
    ];
    if (process.env.NODE_ENV !== "production") return rules;
    return [
      ...rules,
      {
        source: "/(.*)",
        has: [{ type: "header" as const, key: "x-forwarded-proto", value: "https" }],
        // No includeSubDomains or preload: this app also answers on tenant-owned custom domains.
        headers: [{ key: "Strict-Transport-Security", value: "max-age=63072000" }],
      },
    ];
  },
};

export default config;
