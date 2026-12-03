# apps/api — Hono API server

Public read API for the status page, probe ingestion for the Go checker, and a stub for
inbound Slack webhooks.

## Endpoints

| Method | Path                              | Auth        | Purpose |
|--------|-----------------------------------|-------------|---------|
| GET    | `/health`, `/ready`               | none        | k8s probes |
| GET    | `/v1/status`                      | page unlock token, if the page has a password | Aggregate status for the public status page |
| GET    | `/v1/monitors/history`, `/v1/monitors/:slug/history` | same | Daily uptime buckets, default 90 days |
| GET    | `/v1/monitors/latency`, `/v1/monitors/:slug/latency` | same | Latency percentiles / buckets |
| GET    | `/v1/monitors/:slug/badge.svg`, `/v1/status-pages/:pageSlug/badge.svg` | none | SVG badges; a neutral "private" badge for a password-protected page |
| GET    | `/v1/feed.xml`                    | none        | RSS of a page's incidents and maintenance; 404 for a password-protected page |
| POST   | `/v1/pages/unlock`                | page password | Mints the unlock token; throttled per page |
| GET/POST | `/v1/heartbeats/:token`         | the token   | Heartbeat ping |
| GET    | `/v1/probes/monitors`             | probe location token | Checker pulls the monitors assigned to its location |
| POST   | `/v1/probes/results`              | probe location token | Checker posts probe results |
| POST   | `/webhooks/slack`                 | Slack signing secret | Read-only `/status` slash command |
| GET    | `/v1/system/scheduler`            | `PROBE_API_KEY` or `CRON_SECRET` | Retention config + last run + row counts |
| GET/POST | `/v1/system/scheduler/run`      | `PROBE_API_KEY` or `CRON_SECRET` | Retention sweep, plus the drift digest when a week has passed |
| GET    | `/v1/system/checker`              | `PROBE_API_KEY` or `CRON_SECRET` | Checker freshness telemetry |

`/v1/system/*` takes two keys because it has two callers with separate lifecycles: the
dashboard's System page uses `PROBE_API_KEY`, and a hosted scheduler sends `CRON_SECRET`
(Vercel Cron attaches that header itself and can't be told to send anything else).

## Conventions

- **All public endpoints prefix with `/v1`.** Versioning is path-based; bump to `/v2` for
  breaking changes rather than mutating `/v1`.
- **Probe ingestion is the only write path.** Admin writes go through `apps/web` server
  actions hitting `@openmonitor/db` directly. Don't add admin write endpoints here unless
  you've decided to move auth into the API too.
- **State changes that fire notifications insert into `events` in the same transaction**
  as the state change. See `routes/probes.ts` for the pattern. The notifier handles delivery.
- **Probe ingestion writes two stores.** The per-region status, derived status, counters and
  the events row commit together in Postgres; the raw result then goes to ClickHouse outside
  that transaction. That insert is allowed to fail — it's logged, not returned, because a 500
  would make the checker re-post and double-count the failure counter behind auto-incidents.
  Never move a *decision* into ClickHouse for the same reason it's outside the transaction.
- **Queries over probe results go through `@openmonitor/clickhouse`**, not raw SQL here.
- **No auth middleware on public endpoints.** Don't add caching or rate limits here either —
  put them at the ingress/CDN layer in front of the status page. The one exception is
  `POST /v1/pages/unlock`: it runs scrypt per request, so it counts attempts per page in
  Postgres (`hitRateLimit`, 30 a minute, then 429). Per page because the caller is the
  status-page server, so every visitor shares one address; a throttle, never a lockout.
- **Every public read resolves and gates its page the same way.** `resolveStatusPage` then
  `gatePage`/`pageAccess` from `lib/resolve-page.ts`, query validated with `publicQuery` from
  `lib/public-query.ts`, and incidents/maintenances scoped through `lib/page-scope.ts`. A
  host that names a page (custom domain or subdomain) decides it; slugs sent alongside must
  agree or the lookup 404s. Anything behind a password is sent `private, no-store`.
- **The unlock token travels as `Authorization: Bearer`.** `?unlock=` is still read as a
  fallback for older status-page builds; don't add new callers of it. The token is signed
  over the page's password hash, so changing or clearing the password revokes it.
- **Access logs carry no secrets.** `lib/log-line.ts` strips every query string and the
  token in `/v1/heartbeats/<token>`. A new route with a secret in its path adds a rule there.
- **`/v1/status` is bounded.** 50 active and 50 past incidents, each with its opening update
  and the 20 latest (`updateCount` has the real total). `affected` lists only monitors the
  page shows, under the page component's name, never the monitor's internal one.
- **Cross-origin browsers get reads only.** CORS allows GET/HEAD/OPTIONS; `app.ts` also sets
  the security headers and the request body limits (64 KiB, 16 KiB on unlock, 1 MiB on
  heartbeats, whose body is never read).
- **No Slack write commands yet.** Before `/webhooks/slack` changes anything it needs two
  things it lacks: de-duplication of a signed request inside the 5-minute replay window, and
  a Slack-team-to-workspace mapping. Until both exist it stays read-only.

## Adding a new endpoint

1. Add a route file under `src/routes/`.
2. Register it in `src/app.ts` via `app.route("/", yourRoutes)`.
3. If it writes data, do the write in a `db().transaction(...)` block and emit any events in
   the same transaction.
4. If it accepts input, validate with `@hono/zod-validator` — never trust the request body,
   query or path. Build on `@openmonitor/validators`.

## Drift digest

`src/drift-digest.ts` rides the same daily tick and self-gates to once a week via
`scheduled_task_runs`, so a daily cron is all it needs. The gate is a single upsert that
claims the week, so overlapping calls can't both send. It compares each monitor's p95 over
the last week against the same window a month earlier and emits one `digest.drift` event per
workspace, with `monitorIds` set so the notifier's existing routing delivers it. Nothing is
sent when nothing drifted.

It runs after the retention sweep and its failures are caught: a digest that throws must not
stop the sweep that frees disk.

## Retention

`src/scheduler.ts` holds both the sweep and an in-process daily timer. The timer is opt-out
via `RETENTION_ENABLED=off` — turn it off wherever external cron drives
`/v1/system/scheduler/run`, and on a multi-replica deployment, or every replica sweeps.

Last-run state lives in `scheduled_task_runs`, not module scope. Under cron every invocation
starts cold, and an in-memory `lastRun` would report "never" forever on a deployment that
sweeps correctly every night. `nextRunAt` is derived from the clock rather than a resident
timer, so it's right whether or not this process is the one that will run it.

## Environment

See `src/env.ts`. All env vars are validated with Zod at startup; missing or malformed values
crash early with a clear message. `PAGE_UNLOCK_SECRET` is required (32+ chars, no default),
and the placeholder secrets this repo has published are refused.
