# Contributing to OpenMonitor

Thanks for taking the time. This guide covers getting the stack running, the conventions
that keep the codebase coherent, and what a good PR looks like.

## Prerequisites

- [Bun](https://bun.sh) >= 1.2 — package manager and script runner
- Node.js >= 22 — production runtime for the Next.js and Hono apps. The Neon driver
  needs a global `WebSocket`; Node 20 doesn't have one.
- Go >= 1.26 — for `apps/checker`
- Docker + Docker Compose — for Postgres, or the whole stack

## Getting started

The fastest path — everything in Docker, migrations included:

```bash
docker compose up --build
docker compose --profile seed up seed    # demo monitors + admin user
```

| Service | URL |
|---|---|
| Admin | http://localhost:5001 |
| API | http://localhost:5002 |
| Public status page | http://localhost:5003 |
| Notifier (health + cron) | http://localhost:5004 |
| Postgres | localhost:5433 |
| ClickHouse | localhost:5435 |

Seeded login: `admin@openmonitor.local` / `changeme`. Re-seeding keeps an existing admin's
password and existing probe tokens, and never touches real probe history.

For day-to-day development you probably want hot reload instead:

```bash
bun install
cp .env.example .env
# .env.example ships no secrets; web and api refuse to start without them
for k in AUTH_SECRET PROBE_API_KEY PAGE_UNLOCK_SECRET CRON_SECRET; do
  echo "$k=\"$(openssl rand -hex 32)\"" >> .env
done
docker compose up -d postgres
bun run db:migrate
bun run db:seed
bun run dev
```

`apps/checker` is a Go binary and does **not** start with `bun run dev`. Run it separately
with `go run .` from `apps/checker`. It blocks private and loopback targets by default, so
set `CHECKER_ALLOW_PRIVATE_TARGETS=true` to probe `localhost`.

Every port the compose stack publishes is bound to `127.0.0.1`.

## Repository layout

```
apps/
  web          Next.js — admin dashboard. All admin writes live here.
  status-page  Next.js — public status page. Read-only, calls apps/api only.
  api          Hono — public reads, probe ingestion, Slack receiver
  notifier     Worker — drains the events outbox, sends Slack, retries
  checker      Go — runs HTTP/TCP/DNS probes, posts results back

packages/
  db             Drizzle schema, migrations, typed client
  auth           Auth.js v5 config
  notifications  Slack Block Kit templates (pure functions)
  api-client     Typed client used by status-page
  ui             Shared components
  tsconfig       Shared tsconfig presets
```

`CLAUDE.md` at the repo root is the authoritative description of how the pieces fit
together, and each app and package has its own. **Read the relevant one before editing
inside that area** — it will save you a round of review.

## The rules that matter most

These are the ones where a well-meaning change causes real damage:

1. **Writes that fire notifications must go through the outbox.** If a state change should
   produce a Slack message, insert into `events` in the *same transaction*. Never call
   Slack from a write path. This is what prevents lost notifications when Slack is down
   and duplicates when an HTTP write is retried.
2. **Admin writes belong in `apps/web` server actions**, not `apps/api`. `apps/api` is
   public reads plus bearer-authenticated probe ingestion.
3. **`apps/status-page` must not import `@openmonitor/db`.** It calls `apps/api`. This
   keeps the public surface independently deployable.
4. **All tables live in `packages/db/src/schema.ts`.** No ad-hoc tables in app code.
5. **Validate at the boundary with Zod, then trust the inside.** Don't scatter defensive
   checks through internal code.
6. **`@openmonitor/db`, `@openmonitor/auth`, and `@openmonitor/notifications` are
   server-only.** Don't import them into client components.

## How a feature lands

1. **Schema** — edit `packages/db/src/schema.ts`, then hand-write the migration under
   `packages/db/drizzle/` and add a `_journal.json` entry. Do **not** run `db:generate`
   (see Migrations below).
2. **Domain logic** — a server action in `apps/web/src/lib/actions/<feature>.ts`. Validate
   with Zod, wrap multi-row writes in a transaction, emit outbox events if needed.
3. **Admin UI** — a page under `apps/web/src/app/dashboard/<feature>/`.
4. **Public surface** — add the field to `/v1/status` in `apps/api/src/routes/status.ts`,
   mirror the type in `@openmonitor/api-client`, render it in `apps/status-page`.
5. **Notifications** — add the event type to `eventTypeEnum` and a render case in
   `@openmonitor/notifications`.

Repeatable tasks have prepared guides under `.claude/skills/` — adding a monitor, a
notification channel, an SSO provider, a new app or package. Following them keeps changes
consistent without rederiving the conventions.

## Migrations

**Write them by hand. Do not run `bun run db:generate`** — it emits destructive SQL.

Drizzle diffs `schema.ts` against the newest snapshot in `packages/db/drizzle/meta/`, but
that chain stops at `0008` while migrations run well past it; everything from `0009` on was
hand-written without a snapshot. Drizzle therefore compares against a badly outdated picture
and proposes undoing real changes — recreating tables `0009` dropped, reverting later
columns — and prompts with bogus "is this table renamed from …?" questions.

To add a migration:

1. Create `packages/db/drizzle/NNNN_short_name.sql`, separating statements with
   `--> statement-breakpoint`.
2. Append an entry to `packages/db/drizzle/meta/_journal.json` — bump `idx` and give `when`
   a value greater than the previous entry.
3. `bun run db:migrate`.
4. **Test from empty, not just against your existing database.** Ordering bugs only appear
   on a fresh one: `docker compose --profile seed down -v && bun run db:migrate && bun run db:seed`.

Other rules:

- Migrations are checked in under `packages/db/drizzle/` and must be reviewed by hand.
- **Never edit a migration that has shipped.** Add a new one.
- Prefer idempotent statements (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`).
- `migrate.ts` installs the `notify_monitor_changed()` trigger function *before* running
  migrations, because `0013` and `0014` attach triggers that reference it. Keep that
  ordering if you touch the migration runner.

## Before you open a PR

```bash
bun run typecheck                        # must pass
bun run lint                             # must pass
bun run format                           # apply formatting
cd apps/checker && go build ./... && go vet ./...
```

Three things to know about lint:

- `bun run lint` runs biome and oxlint. It must exit 0.
- `bun run lint:types` runs tsgolint per package for type-aware rules. It is
  **informational** — it prints findings and exits 0, and the Next apps are excluded
  because tsgolint can't build a TS program from their tsconfig. Don't add it to a
  gate without first agreeing on a rule set; the defaults flag idiomatic code like
  `if (!url) throw`.
- Some rules are deliberately set to **warn**, not error — non-null assertions, plus a
  batch of pre-existing accessibility and `useExhaustiveDependencies` findings. Warnings
  are visible tech debt, not permission to add more. If you can fix one you touched,
  please do.

`bun run lint:fix` applies biome's safe fixes, then a second pass scoped to
`correctness/noUnusedImports` — that one fix is classified unsafe, so the first pass
leaves unused imports behind.

Avoid a blanket `biome check --write --unsafe`. Its optional-chaining rewrite turns
load-bearing `!` assertions into `?.` and breaks typechecking.

If `typecheck` reports errors inside `.next/types/**`, your build output is stale.
Those files are generated and included by the Next apps' tsconfigs — delete `.next`
and re-run.

## Pull requests

- Keep them focused. One concern per PR reviews far faster.
- Explain **why**, not just what. The diff shows what changed.
- Say how you verified it. "Typecheck and lint pass" is fine for a refactor; a behavior
  change deserves a note about what you actually exercised.
- If you changed the schema, say whether the migration is safe to run against a database
  with existing rows.
- Draft PRs are welcome for early feedback.

## Reporting bugs and requesting features

Use the issue templates. For anything security-related, **do not open a public issue** —
see [SECURITY.md](SECURITY.md).

Features on the "deliberately not built yet" list in `CLAUDE.md` — multi-region probes,
email/SMS notifications, public API tokens, on-call schedules — want a design discussion
before a PR. Open an issue first so the approach can be agreed on.

## License

OpenMonitor is licensed under **AGPL-3.0**. By contributing, you agree that your
contributions are licensed under the same terms. Note that AGPL's network clause means
anyone running a modified version as a service must publish their changes.
