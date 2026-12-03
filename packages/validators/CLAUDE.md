# packages/validators — shared input rules

One definition of every cap and syntax rule for untrusted input, used on both sides of the
boundary: Zod schemas in server actions and API routes, `maxLength` and resolvers in client
forms, and re-checks at output sinks.

## Why its own package

`apps/status-page` may not depend on `@openmonitor/db`, and `packages/auth` must not import
the React UI package, yet both need these rules. So this is zod-only: no drizzle, pg,
`node:*`, React or rrule. It is importable from client components, edge middleware and every
app.

## Conventions

- `LIMITS` equal the column widths. Never set one below its column: a stored row would then
  fail on its next save. Caps go here and in form `maxLength`, not in a migration.
- Helpers with `()` build a fresh schema (`name()`, `httpUrl()`); the ones without are values
  (`uuid`, `port`, `inviteToken`, `searchQuery`, `pagination`).
- URL schemas parse to the normalised `href`. Store that, not the raw input, so the checker,
  Slack and the browser all parse the same string.
- Stored rows predate these rules. Every write-side schema has a plain function for the sink:
  `safeHttpUrl`, `safeLinkUrl`, `safeSlackWebhookUrl`, `isCssColor`, `isSafeCss`,
  `escapeStyleText`, `normalizeRecurrenceRule`. Skip the sink when one returns null or false.
- `isSafeCss` keeps tenant CSS from making a visitor's browser fetch anything: no `url()`
  except an inline `data:image/`, no `@import`, `image-set()`, `expression()`, `behavior:`
  or `-moz-binding`. It is a denylist over text, so it tests the raw text, the text with
  escapes decoded and both again with comments removed. A new CSS feature that loads a
  resource gets a rule and its escaped and comment-split spellings in the tests.
- `normalizeRecurrenceRule` returns the rule it validated. Pass that string to rrule, never
  the stored one, and keep the allowlist tight: rrule walks a never-matching rule to year
  9999, so each allowed shape has to match within a few steps. Time any new key against the
  real library before allowing it.
- `isObviouslyPrivateHost` is a save-time hint. It cannot see DNS; the checker's dial-time
  guard is the control.
- `legacySlug()` for stored slugs and every lookup, `dnsLabelSlug()` for new or changed page
  and workspace slugs. The reserved-name list lives in `@openmonitor/db`; callers add it as a
  server-side refine.
- Not here: Slack escaping and clipping (render-time, in `@openmonitor/notifications`) and
  anything that needs a database lookup.

Every helper has cases in `src/index.test.ts`. A rule that guards a sink gets its bypass
attempts listed there, not just the happy path.
