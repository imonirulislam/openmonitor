# Deploying OpenMonitor

| | Container | Serverless |
|---|---|---|
| `marketing`, `web`, `status-page` | docker compose | Vercel |
| `api` | docker compose / VM | Vercel |
| `notifier` | docker compose / VM | Vercel + an external scheduler |
| `checker` | VM, Fly, anything | **no** — needs raw sockets and a chosen egress region |
| Postgres | docker compose | Neon |
| ClickHouse | docker compose | a small VM, or Tinybird |

## Vercel

One project per app, each with **Root Directory** set to its app folder — the layout in
[Vercel's Turborepo guide](https://vercel.com/docs/monorepos/turborepo).

```bash
for a in marketing status-page api web; do
  (cd "apps/$a" && bunx vercel link --yes --project "openmonitor-$a")
done
cat apps/marketing/.vercel/project.json   # org + project ids, for the CI secrets
```

`vercel link` does **not** set Root Directory. Linking from the app directory creates
`.vercel/` there and leaves Root Directory at `.`. Set it per project, under
Settings → Build & Deployment, and keep "Include source files outside of the Root Directory"
on — the apps import from `packages/`:

```bash
vercel project inspect "$(python3 -c 'import json;print(json.load(open("apps/web/.vercel/project.json"))["projectId"])')"
# Root Directory   apps/web
```

Left at `.`, the deploy fails at the upload rather than the build: `apps/<app>` becomes the
upload base while Next traces server files into the workspace `node_modules` above it, and
`deploy --prebuilt` reports `File does not exist: node_modules/@swc/helpers/…`. The workflow
runs every vercel command from the repo root for the same reason.

Names are cosmetic — CI authenticates with `VERCEL_PROJECT_ID`, so renaming a project later
changes nothing but its default `*.vercel.app` URL. Don't connect these projects to Git;
`.github/workflows/deploy.yml` deploys them, and both would fire on every push.

Every `vercel.json` pins `sin1`, matching Neon in `ap-southeast-1` and the VM in Singapore.
Keep all three together — the status page makes several queries per render and each one is a
round trip. Moving deployment means changing the five `vercel.json` files, the Neon project
(its region is fixed at creation) and the VM, together.

The two Hono apps have no framework preset. Each one's `build` bundles `src/vercel.ts` into
`api/index.js` — a single self-contained function, with a rewrite sending every path to it.

The bundle is not a packaging preference. `@vercel/node` typechecks a TypeScript entrypoint
with compiler options of its own, ignoring both the app tsconfig and the repo root, and
without `strict` Drizzle's insert/update types collapse to a partial column set — the deploy
failed on `TS2353` for columns that exist while CI passed. Shipping JS leaves it nothing to
typecheck, and bundling the dependencies in means nothing to file-trace either.

### Environment

These belong to the **Vercel project**, not GitHub. A GitHub secret only reaches steps that
map it into `env:` — `vercel build` reads what `vercel pull` fetched from the project, and
deployed functions read the project's env at runtime. Neither can see GitHub, so a value
that exists only as a GitHub secret produces `Error: DATABASE_URL must be set` at build.

```bash
export DATABASE_URL='postgresql://…-pooler…?sslmode=require'
export CLICKHOUSE_URL='https://clickhouse.openmonitor.app' ADMIN_EMAIL='you@example.com'
./deploy/vercel-env.sh            # print
./deploy/vercel-env.sh --apply    # set
```

GitHub needs only `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID_*`, and — for the
`migrate` job alone — `DATABASE_URL` and `CLICKHOUSE_*`.

ClickHouse has two accounts:

- **Admin** (`CLICKHOUSE_ADMIN_USER` / `CLICKHOUSE_ADMIN_PASSWORD`) — DDL and user
  management. Only migrate uses it: the VM's `.env` and the GitHub secrets. Never on Vercel.
- **App** (`CLICKHOUSE_USER` / `CLICKHOUSE_PASSWORD`) — `SELECT, INSERT` on `monitor_runs`,
  nothing else. Migrate creates it and re-applies its password on every run. `web`, `api`
  and the notifier connect as this.
- Without `CLICKHOUSE_ADMIN_USER`, migrate uses `CLICKHOUSE_USER` for everything and logs a
  warning — how deployments ran before the split.
- Moving an existing deployment: put the old pair in `CLICKHOUSE_ADMIN_*`, pick a new
  `CLICKHOUSE_USER` (`om_app`) and password, run migrate, then update Vercel and redeploy.
  The old account keeps working throughout, so nothing breaks mid-way.

| Project | Variables |
|---|---|
| all with data | `DATABASE_URL` (Neon **pooled** — the `-pooler` host), `CLICKHOUSE_URL`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` (the app account) |
| `marketing` | `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_STATUS_PAGE_URL`, `NEXT_PUBLIC_REPO_URL` (build time: the pages are prerendered; Docker takes them as build args) |
| `status-page` | `API_URL`, `NEXT_PUBLIC_API_URL` (runtime: public API origin for the RSS link, not needed at build), optional `NEXT_PUBLIC_STATUS_*` branding |
| `web` | `AUTH_SECRET`, `AUTH_URL`, `API_URL`, `PROBE_API_KEY`, `OPERATOR_EMAILS`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_STATUS_PAGE_URL`, optional `SIGNUPS_ENABLED=on` + `STATUS_PAGE_ROOT_DOMAIN` |
| `api` | `PROBE_API_KEY`, `PAGE_UNLOCK_SECRET`, `CRON_SECRET`, `SLACK_SIGNING_SECRET`, `STATUS_PAGE_ROOT_DOMAIN`, **`RETENTION_ENABLED=off`** |
| `notifier` | `CRON_SECRET`, **`NOTIFIER_POLL=off`**, `CLICKHOUSE_URL` (for the alert triage line) |

Leave `NEON_WS_PROXY` unset — local dev only.

`RETENTION_ENABLED=off` and `NOTIFIER_POLL=off` fail silently if forgotten: both start a timer
or loop a frozen function can never run, so they do nothing and look fine.

`OPERATOR_EMAILS` is who may manage shared probe locations and open **Settings → System**
(every workspace's monitors, the retention sweep). Workspace `admin` isn't enough — that role
comes from `workspace_members`, so anyone who creates a workspace has it.

- Unset means nobody: shared locations are read-only and the System tab is hidden for
  everyone. A single-tenant self-host must set it to see System.
- List only addresses you control. With `SIGNUPS_ENABLED=on`, an unclaimed address can be
  registered by anyone.
- Only an operator can deactivate accounts; workspace admins remove members instead.
- An operator address cannot sign up or be invited by link. Create it with the
  `packages/auth` bootstrap script.

`AUTH_SECRET`, `PROBE_API_KEY`, `PAGE_UNLOCK_SECRET` and `CRON_SECRET` come from
`./deploy/gen-secrets.sh`. `web` and `api` refuse to start on a missing one or on a known
placeholder (`change-me-…`, `REPLACE_WITH_…`); `PAGE_UNLOCK_SECRET` has no default and needs
32+ characters, since anyone who knows it can open every password-protected page.
`web` also rejects `build-time-placeholder-not-used-at-runtime` as `AUTH_SECRET`; the check
is skipped only when `SKIP_ENV_VALIDATION` is set, which the image build does.

### Behaviour to expect after upgrading

- Before deploying, run `psql "$DATABASE_URL" -X -f deploy/precheck-caps.sql` (read-only). It
  lists rows stored before the input caps that are now over them; such a row still reads fine,
  but its next save is rejected until it is brought under the cap.
- Migration `0029_sessions_valid_after` must run before the new `web` starts: every dashboard
  request reads that column.
- On https deployments everyone signs in once more and lands in their sign-in workspace: the
  session and workspace cookies are now `__Host-authjs.session-token` and
  `__Host-openmonitor_workspace_id`. The old `__Secure-authjs.session-token` is ignored and
  expires on its own. Plain-http deployments keep the old names.
- Sessions last 7 days, and a password change signs out every other session.
- A pending invite for an existing account is accepted from its link only; Settings → Account
  lists it with Decline.
- Unlock cookies issued before this version stop working: tokens are now signed over the
  page's password hash, so visitors enter the password once more. Changing a page password
  revokes its tokens.
- The notifier delivers only to `https://hooks.slack.com/services/...` or `/triggers/...`.
  A channel pointing at a Slack-compatible endpoint (Mattermost, Discord `/slack`) is marked
  failed, not sent.
- Custom domains that are platform hosts are refused. `web` reads `STATUS_PAGE_ROOT_DOMAIN`
  (optional), `NEXT_PUBLIC_STATUS_PAGE_URL`, `AUTH_URL` and `NEXT_PUBLIC_API_URL` for this.
  With `STATUS_PAGE_ROOT_DOMAIN` unset the root check is skipped, but anything equal to or
  under the `NEXT_PUBLIC_STATUS_PAGE_URL` host is still refused.

### Proxy headers

- **Client IP.** Login, signup and invite rate limits key on one header, chosen by deploy
  target: `x-vercel-forwarded-for` on Vercel (`VERCEL` set), `fly-client-ip` on Fly
  (`FLY_APP_NAME` set), otherwise the **last** hop of `x-forwarded-for`. `web` must sit
  behind a proxy that appends or overwrites it (Caddy, an ingress). With no proxy every
  visitor shares one `unknown` bucket (signup: 5/hour in total).
- **HSTS.** `web`, `status-page` and `marketing` send `max-age=63072000` only in production
  builds and only when the request carries `X-Forwarded-Proto: https`, so the proxy must set
  it (Caddy and Vercel do). `api` does the same when `NODE_ENV=production`; no env var.
- **`HSTS_INCLUDE_SUBDOMAINS=true`** adds `includeSubDomains` on `web` and `marketing`, never
  on `status-page` or `api`. It is read at build time (Docker: `--build-arg`). Off by
  default: on a shared root domain it pins every sibling host to HTTPS for two years.
- **CSP.** The `status-page` `connect-src` is `'self'` only. The browser reaches the API
  through the same-origin `/api/history` route. `NEXT_PUBLIC_API_URL` on `status-page` is read
  at runtime and used only for the footer RSS link.

### Migrations

Vercel doesn't run them. Before deploying:

```bash
DATABASE_URL="postgresql://…-pooler…?sslmode=require" bun run db:migrate
CLICKHOUSE_URL="https://…" bun run --filter @openmonitor/clickhouse migrate
```

Write Postgres migrations by hand — **never run `db:generate`**. See `packages/db/CLAUDE.md`.

Then create the first admin. Signup is closed unless `SIGNUPS_ENABLED=on`, and `db:seed` is
demo data with published credentials:

```bash
DATABASE_URL="postgresql://…" ADMIN_EMAIL=you@example.com \
  bun run --filter @openmonitor/auth bootstrap
```

### CI/CD

`.github/workflows/deploy.yml` deploys on push to `main`: migrate → `api` → `web`, with
`marketing` and `status-page` in parallel. It exists rather than Vercel's Git integration
because Vercel won't migrate, and `web`/`api` must not serve against an older schema.

> Turn off Vercel's automatic Git deploys or every push deploys twice, with no ordering and no
> migration. Project Settings → Git → disconnect, or set the Ignored Build Step to `exit 0`.

Only affected apps deploy; each filter covers its dependency closure, so `packages/ui` hits
three apps and `bun.lock` hits everything.

Secrets: `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID_{MARKETING,STATUS_PAGE,WEB,API}`,
`DATABASE_URL`, `CLICKHOUSE_URL`, `CLICKHOUSE_ADMIN_USER`, `CLICKHOUSE_ADMIN_PASSWORD`,
`CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`. The runner needs to reach both databases — if
ClickHouse is on a private VM, migrate from somewhere that can.

Actions are pinned to commit SHAs and the Vercel CLI to an exact version; bump both by hand.
The workflow token is read-only (`permissions: contents: read`).

## Keeping the status page warm

A serverless function that hasn't been hit is cold, and measured cold start on the status
page is ~3.7s against ~0.5s warm. A status page is by definition first opened when something
has already broken, so that cold start lands on the worst possible request.

Vercel Cron won't fix it: Hobby is 2 jobs once a day. Point a monitor at the status page
instead — the checker probes on its own interval, so the page stays warm and you also find
out when your status page is down, which is worth knowing on its own.

## Status page URLs

Resolved in this order:

| URL | Resolves to |
|---|---|
| `status.acme.com` | the page's `custom_domain` — a customer's own domain always wins |
| `acme.openmonitor.app` | the page slugged `acme` (needs `STATUS_PAGE_ROOT_DOMAIN`) |
| `openmonitor.app/acme` | path only — no wildcard DNS needed |

The subdomain **is** the page slug, not the workspace slug, so one workspace can publish
several independently-addressed pages. `status_pages.slug` is therefore unique across all
workspaces, not within one. Reserved labels and the apex fall through to path routing;
deeper labels are rejected.

Both forms work. The path form needs nothing. The subdomain form needs a wildcard certificate,
which Vercel issues over DNS-01 — normally meaning the domain must sit on Vercel's nameservers.

It doesn't have to. Nest the wildcard one level and delegate only the challenge name, keeping
your own DNS provider authoritative:

| Where | Record | Name | Value |
|---|---|---|---|
| your DNS | NS | `_acme-challenge.status` | `ns1.vercel-dns.com.` |
| your DNS | NS | `_acme-challenge.status` | `ns2.vercel-dns.com.` |
| your DNS | CNAME | `*.status` | `cname.vercel-dns-0.com` (DNS-only, unproxied) |
| Vercel | domain on `status-page` | `*.status.example.com` | |

Then set `STATUS_PAGE_ROOT_DOMAIN=status.example.com` on `api`, and pages resolve at
`<slug>.status.example.com`. Vercel still shows "update your nameservers" — it's advisory, and
the certificate issues anyway.

This only works nested. Vercel excludes apex wildcards from the delegation method, because
`*.example.com` validates at `_acme-challenge.example.com`, the same name that validates the
apex itself — delegating it hands over certificate issuance for the whole zone.

Getting `STATUS_PAGE_ROOT_DOMAIN` wrong here fails quietly: left at `example.com`, the label for
`acme.status.example.com` is `acme.status`, which contains a dot, so host resolution returns null
and **every** subdomain falls through to the default page instead of 404ing.

Slugs are checked against `packages/db/src/reserved-slugs.ts` so nobody can register `app`,
`api` or `mail` and own that hostname.

### Which host header is trusted

The hostname picks the tenant, so a visitor must not be able to choose it.

- Default: the status page reads `Host` and ignores `X-Forwarded-Host`.
- On Vercel (`VERCEL` is set by the platform): `X-Forwarded-Host` is used; Vercel overwrites it.
- `TRUST_PROXY=true` on `status-page`: `X-Forwarded-Host` is used. Set it only behind a proxy
  that rewrites `Host` **and** overwrites `X-Forwarded-Host` on every request. If the proxy
  merely passes the client's header through, anyone can render another tenant's page under
  your hostname.

Most proxies (Caddy, nginx ingress, ALB) preserve `Host`, so leave it unset.

## ClickHouse

Probe results only; everything relational stays in Postgres. A row costs ~2 bytes against ~326
in Postgres, which is what makes months of multi-region history fit a free tier. Retention is a
TTL on the table — nothing to schedule.

One append-only table, ~250 KB/day at four monitors across five regions. A 1 GB VM is plenty.

- **Oracle always-free Ampere** (2 OCPU / 12 GB): free forever, but **home region only** —
  chosen at signup, unchangeable — and Oracle reclaims instances under ~20% CPU (95th
  percentile over 7 days). A box running only a checker is that idle, so co-locate ClickHouse
  and the notifier or it will vanish.
- **GCE always-free e2-micro** (us-west1/central1/east1): no idle policy, one US region.
- **Any small paid VM** — Hetzner CX22 (~$4.59/mo, Ashburn) is the obvious one: real VM,
  `deploy/vm/docker-compose.yml` runs unchanged, no idle policy.
- **Tinybird** free tier is 10 GB and is ClickHouse underneath, but its API is
  datasources-and-pipes, so `@openmonitor/clickhouse` would need a second implementation and
  couldn't run locally.
- **ClickHouse Cloud** has no permanent free tier.

Local compose leaves the admin account (`default`) without a password because the port is
bound to loopback; the apps still connect as the limited `om_app`. Anything reachable needs
a password on both accounts and TLS in front.

## Notifier scheduling

Vercel Cron on Hobby is 2 jobs, once a day, 10s timeout — a daily outbox drain means 24-hour
alert latency, so `apps/notifier/vercel.json` ships **no `crons` block**. Pick one:

- **Vercel Pro** — add it yourself:
  ```json
  "crons": [
    { "path": "/cron/drain", "schedule": "* * * * *" },
    { "path": "/cron/sweep", "schedule": "*/5 * * * *" }
  ]
  ```
- **Cloudflare Workers cron** — free, down to one minute, ~1,500 of 100,000 daily requests:
  ```js
  export default {
    async scheduled(event, env) {
      const path = event.cron === "*/5 * * * *" ? "/cron/sweep" : "/cron/drain";
      await fetch(`${env.NOTIFIER_URL}${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
      });
    },
  };
  ```
- **Don't run it serverless** — same VM as the checker with `NOTIFIER_POLL=on`. It paces
  itself; no scheduler at all.

The API's retention cron *is* daily work, so `apps/api/vercel.json` ships that one.

## Checker

One app per region: the location token determines which region results are attributed to, so a
single app scaled across regions reports everything as one location.

1. **Settings → Probe locations** → create it. Tick "Shared across all workspaces" if every
   tenant should be able to select it. The token shows once.
2. Copy the Fly template, edit `app` and `primary_region`:

```bash
cp deploy/fly/checker.fly.toml deploy/fly/checker-fra.toml
fly launch --no-deploy --copy-config --config deploy/fly/checker-fra.toml
fly secrets set PROBE_TOKEN=omp_… --config deploy/fly/checker-fra.toml
fly deploy --config deploy/fly/checker-fra.toml
```

`shared-cpu-1x` / 256MB is enough. The template pins the machine up rather than autostopping —
with no inbound traffic Fly has nothing to wake it on, and a stopped checker is a region that
silently reports nothing.

**Don't run a checker on an oversubscribed VPS** — Contabo and similar. CPU steal is recorded
as the monitored service being slow, so you get phantom `degraded` results and auto-incidents
for outages that never happened. A prober is one of the few workloads where a noisy neighbour
corrupts the output rather than just slowing it down. Predictable CPU matters more than core
count; Fly's smallest machine is fine.

**There is no free multi-region checker.** Free tiers give one instance in one region; extra
regions are ~$2/month each on Fly, which is what openstatus pays. Starting with one is fine —
`regionPolicy` defaults to `any`, so adding regions later doesn't change existing monitors.

**Private targets are refused.** A checker will not connect to loopback, RFC1918, CGNAT, ULA,
link-local or cloud-metadata addresses — on the first hop, after a redirect, or when a public
name resolves there — and the probe fails with `target address is not allowed (private or
link-local)`. DNS monitors fail when any answer is non-public.

- Shared locations: leave `CHECKER_ALLOW_PRIVATE_TARGETS` unset. With it on, any tenant can
  probe whatever that machine can reach.
- A private location on your own network, monitoring your own internal services: set
  `CHECKER_ALLOW_PRIVATE_TARGETS=true` on that checker only. Link-local and metadata
  (`169.254.0.0/16`, `fe80::/10`) stay blocked even then.
- A monitor assigned to both kinds fails on the shared one and passes on the private one.
- Probes ignore `HTTP_PROXY`/`HTTPS_PROXY`.

To verify a region, watch **Last seen** on the probe locations page; it should tick within one
check interval. `401 unauthorized` in the checker log means the token doesn't match a location,
almost always a truncated paste.

## The one VM

ClickHouse, the notifier and one checker on a single box. `deploy/vm/docker-compose.yml`
runs exactly those three against Neon:

```bash
git clone https://github.com/imonirulislam/openmonitor && cd openmonitor
cp deploy/vm/.env.example deploy/vm/.env    # fill in Neon URL, ClickHouse password, probe token
docker compose -f deploy/vm/docker-compose.yml --env-file deploy/vm/.env up -d --build
```

Put it in the same region as Neon and the Vercel functions — Singapore for
`ap-southeast-1`/`sin1` — since the api writes every probe result to ClickHouse. On Oracle
this is the tenancy's home region, chosen at signup and unchangeable, so it's the fixed point
everything else should be matched to.

Any VM works: Oracle always-free, Hetzner CX22, a droplet. **Fly and Railway are container
platforms, not VMs** — compose doesn't transfer, you'd split this into a service each plus a
volume for ClickHouse. Fly is still the right home for *extra checker regions*, where it's one
container, no volume, and `deploy/fly/checker.fly.toml` already exists.

ClickHouse is fronted by Caddy, which gets a Let's Encrypt certificate for
`CLICKHOUSE_HOSTNAME` on first start — point an A record at the box and open 80/443. Then set
`CLICKHOUSE_URL=https://<that hostname>` plus `CLICKHOUSE_USER` and `CLICKHOUSE_PASSWORD` —
the app account, not the admin one — on the `web` and `api` Vercel projects.

TLS isn't optional here: Vercel has no stable egress IP on Hobby, so you can't allowlist, and
ClickHouse authenticates with HTTP Basic — over plain HTTP the password crosses the internet
in the clear on every query.

`ch-ui` is bound to loopback. Reach it with `ssh -L 5436:127.0.0.1:5436 user@your-vm`.

Sizing: 2 OCPU / 12 GB and the **default ~50 GB boot volume at Balanced performance**. The
whole footprint is under 20 GB — ClickHouse data stays in tens of megabytes for years, the
rest is Docker images and the OS. Don't take a bigger volume or higher VPU for the sake of it;
both bill, and on Oracle the "Always Free Eligible" badge is what tells you a config is
actually free, not the cost estimate.

Port 8123 is not published: Caddy on 443 is the only way in, and the firewall needs 80/443
and SSH, nothing else. With no allowlist possible, the password over TLS is the whole gate
from the internet — which is why Vercel holds only the app account. Keep both passwords
long and generated.

## Self-hosting everything

`docker compose up --build` runs the lot, migrations included. Ports and the seed step are in
[CONTRIBUTING.md](CONTRIBUTING.md).

That file alone is a **dev stack**: published dev-only secrets, every port on 127.0.0.1, and
checkers that may probe private addresses. For a real deployment on one box, layer the
production override on it:

```bash
./deploy/gen-secrets.sh        # then copy the secrets into .env
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

- The override requires `AUTH_SECRET`, `PROBE_API_KEY`, `PAGE_UNLOCK_SECRET`, `CRON_SECRET`,
  `CLICKHOUSE_ADMIN_PASSWORD`, `CLICKHOUSE_PASSWORD`, `AUTH_URL`,
  `NEXT_PUBLIC_STATUS_PAGE_URL` and `NEXT_PUBLIC_API_URL` and stops compose when one is
  missing. It has no defaults. The three URLs are the public origins of `web`,
  `status-page` and `api`; a tenant cannot claim any of those hosts as a custom domain.
- `STATUS_PAGE_ROOT_DOMAIN` defaults to `openmonitor.app` on both `api` and `web`. Set it to
  your own root if pages are served at `<slug>.<root>`; otherwise the default is harmless.
- It unpublishes Postgres, ClickHouse, wsproxy and the notifier, and turns
  `CHECKER_ALLOW_PRIVATE_TARGETS` off. Leave it off unless every workspace is yours.
- Don't add `--profile multi-region`: those checkers are a dev aid and authenticate with
  tokens published in the base file.
- `CLICKHOUSE_ADMIN_PASSWORD` goes on ClickHouse's `default` account, which only migrate
  uses; the apps connect as `om_app` with `CLICKHOUSE_PASSWORD`. Both apply to an existing
  volume on the next `up`.
- The containers run as a non-root user, and image tags are pinned to exact versions in both
  compose files and the Dockerfiles — bump them deliberately.
- The seed profile is disabled here: it creates an admin with a published password and probe
  locations with published tokens. Create the admin with the `bootstrap` script above, mint
  a token under Settings → Probe locations, put it in `.env` as `PROBE_TOKEN` and re-run
  `up -d`. The checker restarts in a loop until then.
- Set `OPERATOR_EMAILS`, or nobody can manage shared locations or open Settings → System.
- App ports stay on loopback. Put a TLS reverse proxy in front of `web`, `api`,
  `status-page` and `marketing`.
- Keep `NOTIFIER_POLL=on` and `RETENTION_ENABLED=on` — containers stay resident and schedule
  themselves.

## Cost

| | |
|---|---|
| Vercel Hobby | $0 (see the cron caveat) |
| Neon free | $0 — 0.5 GB, autosuspends |
| ClickHouse on a free VM | $0 |
| Fly, per extra checker region | ~$2/month |
| Cloudflare DNS | $0 |

Postgres no longer grows with probe volume, so Neon's 0.5 GB isn't the binding constraint —
probe results are in ClickHouse at ~2 bytes a row.

Fully free: Vercel Hobby for the four apps, Neon for Postgres, one always-free VM running
ClickHouse, the notifier (`NOTIFIER_POLL=on`) and one checker. That VM removes the scheduler
problem, and ClickHouse keeps it busy enough to survive Oracle's idle reclamation.
