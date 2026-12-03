# EKS deployment

Skeleton manifests. Search for `TODO` and `REGISTRY` markers — they call out values that
must be set per-environment (your ECR path, ingress hosts, RDS connection string, etc.).

## Prerequisites

- An EKS cluster with an ingress controller (AWS Load Balancer Controller or nginx).
- A Postgres database (RDS / Aurora) reachable from the cluster.
- A secret manager. The `secrets.example.yaml` is a literal Secret as a starting point,
  but production should use ExternalSecrets / SealedSecrets / sops-encrypted manifests.
- A container registry (ECR). Build and push images:

```bash
docker build -t $REG/open-monitor-api:$TAG -f deploy/docker/api.Dockerfile .
docker build -t $REG/open-monitor-web:$TAG -f deploy/docker/web.Dockerfile .
docker build -t $REG/open-monitor-page:$TAG -f deploy/docker/status-page.Dockerfile .
docker build -t $REG/open-monitor-notifier:$TAG -f deploy/docker/notifier.Dockerfile .
docker build -t $REG/open-monitor-checker:$TAG -f deploy/docker/checker.Dockerfile .
docker push $REG/open-monitor-api:$TAG  # ...etc
```

## Apply order

```bash
# 1. Namespace
kubectl apply -f deploy/k8s/namespace.yaml

# 2. Secrets (replace the example with your real secret-management flow first)
kubectl apply -f deploy/k8s/secrets.example.yaml
#    Four Secrets: shared app keys, web-only (AUTH_SECRET), checker-only (PROBE_TOKEN)
#    and migrate-only (ClickHouse admin). Fill every empty value
#    (./deploy/gen-secrets.sh). api will not start without PROBE_API_KEY and
#    PAGE_UNLOCK_SECRET. Two fail quietly: web starts but every sign-in fails without
#    AUTH_SECRET, and with CRON_SECRET empty the cron endpoints refuse every call.
#    Set OPERATOR_EMAILS too, or nobody sees Settings -> System.

# 3. Migrate the database
kubectl apply -f deploy/k8s/migrate-job.yaml --replace
kubectl -n open-monitor wait --for=condition=complete --timeout=120s job/db-migrate

# 4. Apps
kubectl apply -f deploy/k8s/api.yaml
kubectl apply -f deploy/k8s/notifier.yaml
kubectl apply -f deploy/k8s/checker.yaml
#    web.yaml: set NEXT_PUBLIC_STATUS_PAGE_URL and NEXT_PUBLIC_API_URL to the public origins
kubectl apply -f deploy/k8s/web.yaml
kubectl apply -f deploy/k8s/status-page.yaml

# 5. Ingress (after DNS / certs are ready)
kubectl apply -f deploy/k8s/ingress.yaml

# 6. Network policy (set the load balancer CIDR in it first)
kubectl apply -f deploy/k8s/networkpolicy.yaml
```

## Hardening in these manifests

- Replace `REGISTRY` and `TAG` in every image; pin a tag you pushed or a digest, never
  `latest`.
- Pods run as non-root (uid 1000; the checker 65532) with `RuntimeDefault` seccomp, no
  privilege escalation, all capabilities dropped and no service-account token. The checker
  also has a read-only root filesystem.
- Every Deployment names its secret keys. The checker gets `PROBE_TOKEN` and nothing else —
  no `DATABASE_URL`, so it picks up monitor changes on the 30s refresh.
- `networkpolicy.yaml` needs a CNI that enforces NetworkPolicy (Calico, Cilium, or the VPC
  CNI with its policy agent on). Without one it applies cleanly and does nothing.
- The migrate Job signs in to ClickHouse as the admin and creates the app account
  (`SELECT, INSERT` on `monitor_runs`) that web, api and notifier use.

## Hosts

The ingress assumes three hostnames — set them in your DNS:

| Hostname              | Service     |
|-----------------------|-------------|
| `status.example.com`  | status-page |
| `status-admin.example.com` | web (admin) |
| `status-api.example.com`   | api         |

You can collapse to a single host with path routing if preferred — adjust `ingress.yaml`
accordingly. Don't expose the api on the same host as admin without auth in front of it.

## Multi-region probing

Run one `checker` Deployment per region cluster, each with its own `PROBE_TOKEN`. They
all post results to the same API. The admin UI doesn't yet split status by region — that's
a future enhancement.
