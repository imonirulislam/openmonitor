# packages/auth — Authentication

Auth.js v5 (NextAuth) with the Drizzle adapter. Used by `apps/web` (admin).

## Design

- **Strategy: JWT.** No DB session table reads on every request — fast for dashboard rendering.
  The `sessions` table is still in the schema because the Drizzle adapter expects it for
  account linking and OIDC flows, but Credentials login does not write to it.
- **Roles live in the JWT.** `role` is loaded into the token on `jwt({ user })` and surfaced on
  `session.user.role`. Don't hit the DB on every request to fetch the role.
- **Email is the identity key.** `users.email` is uniquely indexed and lowercased on insert.
  When SSO providers are enabled, `allowDangerousEmailAccountLinking: true` links by email so
  a Credentials user can sign in via Google/JumpCloud later without creating a duplicate.

## Sessions and cookies

- JWT, 7-day rolling `maxAge`. A JWT can't be recalled, so revocation is a database check:
  `requireLiveSession()` in `apps/web/src/lib/workspace.ts` refuses an inactive user or a token
  whose `authTime` is older than `users.sessions_valid_after`.
- `authTime` is set in the `jwt` callback only when `user` is present (a real sign-in). Never set
  it on `trigger === "update"`, and never compare `iat`: Auth.js re-issues the token on every
  session read, so `iat` keeps moving.
- To revoke, set `sessionsValidAfter: new Date()` (app clock, same one as `authTime`).
- `secureCookies()` in `src/cookies.ts` decides Secure + `__Host-` names from the scheme of
  `AUTH_URL`/`NEXTAUTH_URL`, or `VERCEL=1` when neither is set. Never from `NODE_ENV`: compose
  runs production over http://localhost.
- Over https the session and callback-url cookies are `__Host-authjs.*`, so a tenant status
  page on a sibling subdomain can't shadow them. Don't add a `domain` to them.

## Login limits

- 10 per 15 min per email + IP, always.
- 100 per hour per email. Anyone can fill it for a victim, so a browser that has signed in to
  that account before skips it and gets 10 per 15 min of its own instead.
- That browser is known by the device cookie in `src/device.ts`: HMAC-signed with a key derived
  from `AUTH_SECRET`, 180 days, `__Host-openmonitor_device` over https. Reissued on every
  sign-in; dead once `sessions_valid_after` passes its issue time or the user is deactivated.
- It is written through `next/headers` from `authorize`, so `providers.ts` only runs inside Next.

## Adding a new SSO provider

1. Open `src/providers.ts`. Pick the matching pattern in the commented examples (Google or JumpCloud).
2. Uncomment the provider entry and import.
3. Add the env vars to `.env.example` (and to your secret store for production).
4. For generic OIDC (JumpCloud, Okta, Azure AD), use `type: "oidc"` and supply `issuer` —
   Auth.js auto-discovers the rest via well-known config.
5. Restart the web app. New users authenticated via the provider get `role: "viewer"` by default.
   Promote them via the admin UI.

## Password hashing

scrypt from `node:crypto`. Hashes carry their parameters, `scrypt$N=…$r=…$p=…$salt$hash`.

- `hashPassword`: user accounts, N=2^15. `hashPagePassword`: status-page passwords, N=2^14,
  because the public unlock endpoint verifies them.
- `verifyPassword` uses the stored N/r/p and returns false outside N in [2^10, 2^17] (power of
  two), r ≤ 16, p ≤ 4. They come from the database, so they are bounded before scrypt runs.
- A login with a hash below the user cost is rehashed in `providers.ts` (best effort). To raise
  the cost, change `USER_PARAMS`; `needsRehash` picks the old hashes up.
- `packages/db/src/seed.ts` has its own copy of the hasher. Keep it in step.

## Bootstrap

There is no signup route. `src/bootstrap.ts` creates the first workspace and admin on an empty
database:

```bash
ADMIN_EMAIL=you@example.com bun run --filter @openmonitor/auth bootstrap
```

Generates a password and prints it once unless `ADMIN_PASSWORD` is set. Idempotent — an
existing email keeps its password and only gains the membership. It lives here rather than in
`packages/db` because it needs the hasher, and db importing auth would be a cycle.

Don't use `db:seed` for this: it writes demo monitors and probe tokens whose values are in the
repository.

## What this package does NOT do

- It does not export Next.js route handlers. `apps/web/src/auth.ts` calls `NextAuth(authConfig)`
  and exports the handlers there — keeping the framework-specific glue in the app, not the package.
- It does not gate routes. Use `auth()` from `apps/web/src/auth.ts` in server components or
  middleware.
