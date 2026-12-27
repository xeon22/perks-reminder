# Running Perks Reminder on Kubernetes

The image runs the web UI and JSON API (`perks-reminder ui`). It does not serve MCP over HTTP; use the
stdio MCP server (`perks-reminder mcp`) on a machine where your agent runs.

## Security model

- The app has **no login**. Put it behind an authenticating ingress (OIDC proxy, basic auth, VPN).
- It refuses a non-loopback bind unless `--trust-proxy-auth` is set (the image's default command sets it)
  and `PERKS_UI_ALLOWED_HOSTS` lists the public host name(s). Requests with any other `Host` get 403.
- `PERKS_UI_TOKEN` (optional) adds a shared-secret check on top; `/healthz` needs neither.
- Run **one replica** with `strategy: Recreate`. The ledger is one JSON file with no cross-process lock.
- The pod needs outbound HTTPS to `opencard-db.davidweng.workers.dev` (card search) and
  `www.perks-reminder.com` (catalog refresh). Searches send only the search text.

## Build

The `Container image` workflow (`.github/workflows/image.yml`) builds, smoke-tests, and pushes `ghcr.io/xeon22/perks-reminder-ui` on every push to `custom`. A new ghcr package is private: either make it public in the package settings or add an `imagePullSecret`. To build locally instead:

```bash
docker build -t perks-reminder:0.6.0 .
bash scripts/check-container.sh        # smoke test: non-root, read-only rootfs, Host check, persistence
# e.g. kind load docker-image perks-reminder:0.6.0   /   minikube image load perks-reminder:0.6.0
```

## Pull secret

The ghcr package is private, so the Deployment references an image pull secret named `ghcr-pull` in its own namespace. Create it once (never commit it) with a classic GitHub token that has only the `read:packages` scope:

```bash
kubectl create secret docker-registry ghcr-pull -n <namespace> \
  --docker-server=ghcr.io --docker-username=<github-user> --docker-password=<token>
```

The Pod stays in `ImagePullBackOff` until this secret exists. Under Flux, manage it with SOPS or your usual secret mechanism instead of creating it by hand.

## Deploy

1. Edit `deployment.yaml`: set `PERKS_UI_ALLOWED_HOSTS` and the `image`.
2. `kubectl apply -f deploy/kubernetes/pvc.yaml -f deploy/kubernetes/deployment.yaml -f deploy/kubernetes/service.yaml`
3. Copy and adapt `ingress.example.yaml` (and optionally `networkpolicy.example.yaml`, `secret.example.yaml`).

The `*.example.yaml` files are templates and are not part of the default apply.

## Backups

Everything lives in `/data/ledger.json` (plus a catalog cache under `/data/.perks-reminder`). Snapshot the PVC,
or export it with the CLI:
`kubectl exec deploy/perks-reminder -- node /app/packages/local-mcp/dist/cli.js export --ledger /data/ledger.json > ledger-backup.json`
(`perks-reminder import` restores it).
