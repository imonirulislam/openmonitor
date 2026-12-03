---
name: run-locally
description: Get the whole stack running on the user's machine. Use when the user says "how do I run this," "set up dev," or asks about local development.
---

# Run the stack locally

## First time

```bash
# 1. Install all workspace deps
bun install

# 2. Copy env, then append secrets. .env.example ships none: web and api refuse
#    to start without them and reject the old "change-me-…" placeholders.
cp .env.example .env
for k in AUTH_SECRET PROBE_API_KEY PAGE_UNLOCK_SECRET CRON_SECRET; do
  echo "$k=\"$(openssl rand -hex 32)\"" >> .env
done

# 3. Start the datastores
docker compose up -d postgres clickhouse

# 4. Run migrations — Postgres schema, then the ClickHouse table
bun run db:migrate
bun run --filter @openmonitor/clickhouse migrate

# 5. Seed admin user + example monitors
bun run db:seed
# Output prints the admin credentials. Default: admin@openmonitor.local / changeme.

# 6. Start everything in parallel
bun run dev
```

| Service     | URL                       |
|-------------|---------------------------|
| Admin       | http://localhost:5001     |
| API         | http://localhost:5002     |
| Status page | http://localhost:5003     |
| Postgres    | localhost:5433            |

The Go checker (`apps/checker`) does NOT start with `bun run dev` — it's a Go binary, not a
node app. Run it separately:

```bash
cd apps/checker
PROBE_TOKEN=omp_dev_local_change_me CHECKER_ALLOW_PRIVATE_TARGETS=true go run .
```

It reads its real environment, not `.env`, and exits without `PROBE_TOKEN` (the seed
creates the location for `omp_dev_local_change_me`). `CHECKER_ALLOW_PRIVATE_TARGETS=true`
is what lets it probe `localhost` and other private addresses; without it those monitors
fail with `target address is not allowed (private or link-local)`. Local use only — a
checker serving other people's monitors must leave it off.

## Sanity checks

- Visit http://localhost:5001/login and sign in with the seeded admin.
- Visit http://localhost:5003 — should show 4 monitors with "Unknown" status until the
  checker runs.
- Once the checker runs, statuses update within `intervalSeconds`.

## Common issues

- **web or api exits on startup naming `AUTH_SECRET`, `PROBE_API_KEY`, `PAGE_UNLOCK_SECRET`
  or `CRON_SECRET`** — the value is missing, too short (`PAGE_UNLOCK_SECRET` needs 32+
  chars) or one of the old placeholders. An `.env` copied before this check existed still
  has `change-me-…` values; delete those lines and run the loop from step 2. The same
  `.env` feeds `docker compose`, so this applies to the Docker path too.
- **No System tab under Settings** — it is operator-only. Put your login email in
  `OPERATOR_EMAILS` in `.env` and restart web. The Docker stack defaults it to the seeded
  admin.
- **Monitor fails with `target address is not allowed`** — the checker is running without
  `CHECKER_ALLOW_PRIVATE_TARGETS=true` and the target is loopback or private.
- **DB connection refused** — `docker compose ps` to confirm Postgres is up; `docker
  compose logs postgres` to see why if not.
- **Checker can't reach api** — make sure `bun run dev` started the API (port 5002). The
  checker uses `API_URL` from env.
- **Slack messages not firing** — there's no notification channel seeded by default. Add
  one in /dashboard/channels and link it to a monitor.

## Full stack via Docker

```bash
docker compose up --build                  # everything, migrations included
docker compose --profile seed up seed      # optional: demo monitors + admin user
docker compose --profile multi-region up -d --build   # 4 extra regional checkers
```

The `multi-region` profile adds checkers for eu-west, us-east, ap-south and sa-east
next to the default `local` one. The seed creates a shared probe location for each,
with token `omp_dev_<region>_change_me`. Useful for exercising the per-region status
reduction and the Regions panel; all five probe from the same host so latency is not
representative.

`docker-compose.yml` is a dev stack: with an empty or absent `.env` it falls back to
published dev-only secrets, binds every port to 127.0.0.1, and runs its checkers with
`CHECKER_ALLOW_PRIVATE_TARGETS=true`. Never expose it as-is; a real host layers
`docker-compose.prod.yml` on top (see DEPLOYMENT.md).

This builds and runs all five apps + Postgres. A one-shot `migrate` service applies
migrations before any schema-reading service starts, so this works on an empty volume
with no manual step. Seeding is behind a profile so a real deployment never gets the
known-password admin user.

- The seed refuses a `DATABASE_URL` host other than `localhost`, `127.0.0.1`, `::1` or
  `postgres` (`SEED_ALLOW=1` overrides). Re-running it keeps an existing admin password and
  existing probe tokens, and deletes only its own `seed`-region rows in ClickHouse.
- ClickHouse: `migrate` signs in as `default` and creates `om_app` (SELECT, INSERT on
  `monitor_runs`); the containers connect as that. Host-side `bun run dev` needs no
  ClickHouse credentials in `.env` and connects as `default`.
- Containers run as a non-root user; image tags are pinned to exact versions.

Slower iteration than `bun run dev` for TS apps, but useful for verifying the
production build path.

## Tearing down

```bash
docker compose down                         # stop, keep data
docker compose --profile seed down -v       # stop and wipe Postgres volume
```

Include `--profile seed` when wiping. A plain `down` skips profile-gated services, leaving
the `seed` container behind still attached to the network that just got deleted — the next
`docker compose --profile seed up seed` then fails with `network ... not found`.
