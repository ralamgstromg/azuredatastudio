#!/usr/bin/env bash
set -euo pipefail

if [ -z "${ADS_ACCESS_KEY:-}" ] || [ "${#ADS_ACCESS_KEY}" -lt 12 ]; then
	echo "[entrypoint] FATAL: ADS_ACCESS_KEY debe definirse y tener al menos 12 caracteres." >&2
	exit 1
fi

ADS_INTERNAL_TOKEN="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
export ADS_INTERNAL_TOKEN
export ADS_UPSTREAM_HOST="127.0.0.1"
export ADS_UPSTREAM_PORT="9888"
export ADS_LISTEN_HOST="0.0.0.0"
export ADS_LISTEN_PORT="${ADS_LISTEN_PORT:-8080}"

mkdir -p /data/server /data/user /data/extensions

node /app/out/server-main.js \
	--host 127.0.0.1 \
	--port 9888 \
	--connection-token "$ADS_INTERNAL_TOKEN" \
	--accept-server-license-terms \
	--server-data-dir /data/server \
	--user-data-dir /data/user \
	--extensions-dir /data/extensions &
ADS_PID=$!

node /app/docker/web-server/server.js &
GW_PID=$!

cleanup() {
	kill "$GW_PID" "$ADS_PID" 2>/dev/null || true
	wait "$GW_PID" "$ADS_PID" 2>/dev/null || true
}
trap cleanup SIGTERM SIGINT

wait -n "$ADS_PID" "$GW_PID"
EXIT_CODE=$?
cleanup
exit "$EXIT_CODE"
