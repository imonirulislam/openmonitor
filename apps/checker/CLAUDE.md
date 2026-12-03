# apps/checker — HTTP probe worker (Go)

Stateless worker. Pulls the list of enabled monitors from `apps/api`, runs HTTP probes on a
per-monitor interval, posts results back. Multiple replicas can run safely — the API is the
source of truth for monitor state and emits events on transitions.

## Why Go

- Cheap per-probe overhead (one goroutine, low memory).
- Simple deploy: single static binary, `FROM scratch` image.
- Easy to add per-region replicas — give each deployment its own `PROBE_TOKEN`.
  The region is a property of the token, resolved server-side, so a checker can't
  attribute results to a region it isn't.

## Design

- `runner.go` keeps a goroutine per monitor. Each goroutine ticks at the monitor's interval.
- Refreshes the monitor list every `CHECKER_REFRESH_INTERVAL` (default 30s) — picks up new
  monitors and stops probes for monitors that were deleted/disabled.
- Initial probe is jittered by `now % interval` so a fleet restart doesn't dogpile all
  monitors at the same instant.
- `MIN_INTERVAL` is 10s, hardcoded, to keep us from accidentally creating a DDoS tool.

## Configuration

| Env var                       | Default                  |
|-------------------------------|--------------------------|
| `PROBE_TOKEN`                 | **required** — fatal if unset |
| `API_URL`                     | `http://localhost:5002`  |
| `CHECKER_REFRESH_INTERVAL`    | `30s`                    |
| `CHECKER_DEFAULT_TIMEOUT_MS`  | `10000` (or as duration) |
| `DATABASE_URL`                | unset — see below        |
| `CHECKER_ALLOW_PRIVATE_TARGETS` | `false` — see below    |
| `CHECKER_REQUIRE_HTTPS`       | unset — see below        |

`PROBE_TOKEN` is the whole identity: the region is a property of the token, resolved
server-side. Get one from Settings → Probe locations; it's shown once, because only its
SHA-256 hash is stored. A lost token is rotated, not recovered.

`API_URL` over `http://` sends the token and every result in the clear. The checker logs a
warning at start when the host is not loopback or a single-label name (a compose or
same-namespace service); `CHECKER_REQUIRE_HTTPS=1` turns the warning into a fatal.

## Target guard (SSRF)

Monitor targets are tenant input, so `netguard.go` decides what a probe may reach.

- Default: loopback, RFC1918, CGNAT, ULA, link-local, multicast, NAT64/6to4 and reserved
  ranges are refused with `target address is not allowed (private or link-local)`.
- `CHECKER_ALLOW_PRIVATE_TARGETS=true` opens the private ranges. Set it on a private
  location or a self-host (the root `docker-compose.yml` does); never on the shared fleet.
- Link-local (`169.254.0.0/16`, `fe80::/10`) and cloud metadata addresses (incl. Azure WireServer `168.63.129.16`) stay blocked
  even with the flag on.
- HTTP and TCP check in `net.Dialer.Control`, on the address actually connected to. That is
  the only place that covers redirect hops and DNS rebinding — don't move it to a URL or
  pre-resolve check.
- DNS probes never dial, so `prober_dns.go` checks on its own: no IP literals or internal
  names, lookups are rooted (no search domains), and any non-public answer fails the probe.
- Probes ignore `HTTP_PROXY`/`HTTPS_PROXY` (`transport.Proxy = nil`); through a proxy the
  guard would see the proxy's address, not the target's.
- The API client in `api.go` is deliberately unguarded: `API_URL` is an internal address.
- Tests reach loopback `httptest` servers by swapping `dialAllowed`.

## Stdlib only

No external Go modules. `go.mod` is empty on purpose — stdlib `net/http`, `encoding/json`,
`context`, `time` are enough.

## What this does NOT do

- No DB access for probe data — monitors and results both go through the API.

  `DATABASE_URL` is the one exception and it's optional: when set, the checker also
  `LISTEN`s on `pg_notify('monitor_changed', …)` and refreshes immediately instead of
  waiting up to `CHECKER_REFRESH_INTERVAL`. `deploy/vm` deliberately leaves it unset so the
  probe box holds no Postgres credentials; the cost is up to 30s to pick up a new monitor.
- No retry on probe-result POST failures yet. If the API is down, results are dropped.
  When that becomes a problem, add a small in-memory ring buffer with timed flush —
  don't add a local SQLite cache.
- No alerting. The API decides which probe results count as transitions and emits events.
