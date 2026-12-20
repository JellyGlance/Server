#!/usr/bin/env bash
# Page check against a throwaway install: Postgres, the media-server stub from the upgrade test and
# the image under test, then scripts/page-check.mjs over every page. Docker and Node only; no secrets.
#
#   IMAGE       image under test (default jellyglance:upgrade-test)
#   HOST_PORT   host port for the app (default 3310)
#   OUT_DIR     screenshots and report.json (default ./page-check-out)
#   CHROME_PATH Chrome to drive (default /usr/bin/google-chrome)
set -euo pipefail

IMAGE="${IMAGE:-jellyglance:upgrade-test}"
PG_IMAGE="${PG_IMAGE:-mirror.gcr.io/library/postgres:18-alpine}"
HOST_PORT="${HOST_PORT:-3310}"
PREFIX="${PREFIX:-jg-page-check}"
NET="${PREFIX}-net"
DB="${PREFIX}-db"
APP="${PREFIX}-app"
STUB="${PREFIX}-stub"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "${HERE}/../.." && pwd)"

# Throwaway values for a throwaway install; nothing here is a real credential.
PG_PASS="page-check-db"
JF_KEY="upgrade-test-key"
ADMIN_USER="page-check-admin"
ADMIN_PASS="Page-Check-Pass-1"
APP_URL="http://127.0.0.1:${HOST_PORT}"

cleanup() {
  docker rm -f "${APP}" "${DB}" "${STUB}" >/dev/null 2>&1 || true
  docker network rm "${NET}" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup

docker network create "${NET}" >/dev/null
docker run -d --name "${STUB}" --network "${NET}" --entrypoint node -v "${ROOT}/scripts/upgrade-test:/stub:ro" \
  -e STUB_PORT=8096 -e STUB_API_KEY="${JF_KEY}" "${IMAGE}" /stub/media-server-stub.cjs >/dev/null
docker run -d --name "${DB}" --network "${NET}" -e POSTGRES_PASSWORD="${PG_PASS}" -e POSTGRES_DB=jellyglance "${PG_IMAGE}" >/dev/null
for _ in $(seq 1 30); do docker exec "${DB}" pg_isready -U postgres -d jellyglance >/dev/null 2>&1 && break; sleep 1; done

docker run -d --name "${APP}" --network "${NET}" -p "127.0.0.1:${HOST_PORT}:3000" \
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD="${PG_PASS}" -e POSTGRES_IP="${DB}" -e POSTGRES_PORT=5432 -e POSTGRES_DB=jellyglance \
  -e JWT_SECRET="page-check-jwt-$(date +%s)" -e TZ=UTC \
  -e JF_HOST="http://${STUB}:8096" -e JF_API_KEY="${JF_KEY}" \
  -e JS_AUTH_MODE=local -e JS_USER="${ADMIN_USER}" -e JS_PASSWORD="${ADMIN_PASS}" -e JS_SKIP_FIRST_RUN=true \
  -e JG_DISABLE_SERVER_AUTOMATION=1 -e JG_DISABLE_NOTIFICATIONS=1 \
  -e API_RATE_LIMIT_MAX=10000 -e STATIC_RATE_LIMIT_MAX=10000 \
  "${IMAGE}" >/dev/null

for _ in $(seq 1 90); do
  state="$(curl -fsS "${APP_URL}/auth/isConfigured" 2>/dev/null | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{process.stdout.write(String(JSON.parse(d).state))}catch{}})' || true)"
  [ "${state}" = "2" ] && break
  sleep 2
done
[ "${state:-}" = "2" ] || { docker logs --tail 60 "${APP}"; echo "the app did not finish starting" >&2; exit 1; }

cd "${ROOT}"
JG_URL="${APP_URL}" JG_USER="${ADMIN_USER}" JG_PASSWORD="${ADMIN_PASS}" CHROME_PATH="${CHROME_PATH:-/usr/bin/google-chrome}" \
  OUT_DIR="${OUT_DIR:-page-check-out}" node scripts/page-check.mjs "$@"
