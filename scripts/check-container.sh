#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
#
# Builds the image and smoke-tests it the way the Kubernetes Deployment runs it:
# non-root, read-only root filesystem, all capabilities dropped, ledger on a volume.
# Usage: bash scripts/check-container.sh   (needs a running Docker daemon)
set -euo pipefail

IMAGE="${IMAGE:-perks-reminder:check}"
SUFFIX="$$"
NAME="perks-check-$SUFFIX"
VOLUME="perks-check-data-$SUFFIX"
HOSTNAME_ALLOWED="perks.example"

cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker volume rm -f "$VOLUME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "ok: $*"; }

# GET <path> with a Host header, printing the status code. Runs inside the container (no curl in the image).
http_status() {
  local path="$1" host="$2"
  docker exec "$NAME" node -e '
    const http = require("node:http");
    http.get({ host: "127.0.0.1", port: 8080, path: process.argv[1], headers: { Host: process.argv[2] } },
      (res) => { console.log(res.statusCode); res.resume(); }).on("error", () => console.log("000"));
  ' "$path" "$host"
}

http_body() {
  local path="$1" host="$2"
  docker exec "$NAME" node -e '
    const http = require("node:http");
    http.get({ host: "127.0.0.1", port: 8080, path: process.argv[1], headers: { Host: process.argv[2] } },
      (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => console.log(b)); });
  ' "$path" "$host"
}

wait_healthy() {
  for _ in $(seq 1 40); do
    if [ "$(http_status /healthz anything.invalid 2>/dev/null || true)" = "200" ]; then return 0; fi
    sleep 0.5
  done
  return 1
}

run_ui() {
  docker run -d --name "$NAME" \
    --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
    -v "$VOLUME:/data" \
    -e "PERKS_UI_ALLOWED_HOSTS=$HOSTNAME_ALLOWED" \
    "$IMAGE" >/dev/null
}

docker build -t "$IMAGE" . >/dev/null || fail "image build"
pass "image builds"

docker volume create "$VOLUME" >/dev/null
run_ui
wait_healthy || { docker logs "$NAME" >&2; fail "/healthz never returned 200"; }
pass "/healthz is 200 (any Host)"

[ "$(http_status /api/imported evil.example)" = "403" ] || fail "wrong Host was not rejected with 403"
pass "wrong Host gets 403"

[ "$(http_status /api/imported "$HOSTNAME_ALLOWED")" = "200" ] || fail "allowed Host was rejected"
pass "allowed Host gets 200"

UID_IN_CONTAINER="$(docker exec "$NAME" id -u)"
[ "$UID_IN_CONTAINER" != "0" ] || fail "container runs as root"
pass "runs as uid $UID_IN_CONTAINER (not root)"

# Write a card with the CLI against the same volume, restart the UI, and read it back.
docker run --rm --read-only --tmpfs /tmp --cap-drop ALL -v "$VOLUME:/data" "$IMAGE" \
  add "csp" --ledger /data/ledger.json --opened 2026-01-15 >/dev/null || fail "CLI add on the volume"
docker restart "$NAME" >/dev/null
wait_healthy || fail "UI did not come back after restart"
docker exec "$NAME" test -f /data/ledger.json || fail "ledger file missing after restart"
http_body /api/wallet "$HOSTNAME_ALLOWED" | grep -q '"card:csp"' || fail "card did not persist across restart"
pass "ledger persists across container restart"

echo "All container checks passed."
