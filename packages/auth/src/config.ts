import { DrizzleAdapter } from "@auth/drizzle-adapter";
import { db, schema } from "@openmonitor/db";
import type { NextAuthConfig } from "next-auth";
import { edgeAuthConfig } from "./edge-config";
import { buildProviders } from "./providers";

export type { UserRole } from "./edge-config";

const PLACEHOLDER_AUTH_SECRETS = new Set([
  "change-me-to-a-32-byte-random-secret",
  "build-time-placeholder-not-used-at-runtime",
  "REPLACE_WITH_32_BYTE_SECRET",
]);

/** Published values sign forgeable sessions. The Docker build sets SKIP_ENV_VALIDATION. */
function assertAuthSecret(): void {
  if (process.env.SKIP_ENV_VALIDATION) return;
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
  if (secret && PLACEHOLDER_AUTH_SECRETS.has(secret.trim())) {
    throw new Error(
      "AUTH_SECRET is a published placeholder. Generate one with deploy/gen-secrets.sh.",
    );
  }
}

assertAuthSecret();

/**
 * Full Auth.js config — used everywhere except middleware. Pulls in the
 * Drizzle adapter (postgres = Node-only) and the Credentials provider
 * (node:crypto scrypt = Node-only). Middleware uses `edgeAuthConfig` instead.
 */
export const authConfig: NextAuthConfig = {
  ...edgeAuthConfig,
  adapter: DrizzleAdapter(db(), {
    usersTable: schema.users,
    accountsTable: schema.accounts,
    sessionsTable: schema.sessions,
    verificationTokensTable: schema.verificationTokens,
  }),
  providers: buildProviders(),
};
