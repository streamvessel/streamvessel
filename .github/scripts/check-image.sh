#!/usr/bin/env bash
# Starts ghcr.io/streamvessel/streamvessel:TAG, already built or pulled, with the self-hosting
# compose.yaml on an empty database, and checks that the server and the web app answer.
#
#   .github/scripts/check-image.sh TAG
set -euo pipefail
cd "$(dirname "$0")/../.."

work="$(mktemp -d)"
cat > "$work/.env" <<ENV
STREAMVESSEL_VERSION=${1:?usage: check-image.sh TAG}
APP_PASSWORD=image-check-only
POSTGRES_PASSWORD=image-check-only
PUBLIC_URL=http://localhost:8080
EMAIL_FROM=check@example.com
APP_EMAIL_SMTP_HOST=smtp.example.com
ENV
cp compose.yaml "$work/"
compose() { docker compose --project-name streamvessel-image-check --project-directory "$work" "$@"; }

finish() {
    status=$?
    [ "$status" -eq 0 ] || compose logs --tail 200 || true
    compose down --volumes || true
    rm -rf "$work"
    exit "$status"
}
trap finish EXIT

# Waits for compose.yaml's health check, which covers the database and its migrations.
compose up --detach --wait --wait-timeout 240

# The web app's index page at /, and an API answer that is not that page under /be.
curl -fsS http://127.0.0.1:8080/ | grep -q '<app-root'
curl -fsS http://127.0.0.1:8080/be/api/install/config | jq -e .signIn
# Unprivileged, and still able to read the AOT cache, which the JVM otherwise drops silently.
compose exec -T streamvessel sh -c 'test "$(id -u)" != 0 && test -r /app/application/app.aot'
# Without a key the server refuses and names the variable to set. Our own deployment's code, which
# must stay out of the image, would answer first with another message.
output="$(timeout 120 docker run --rm "ghcr.io/streamvessel/streamvessel:$1" 2>&1)" || true
grep -q 'APP_PASSWORD is not set' <<<"$output" || { echo "$output"; exit 1; }
echo "The image starts, migrates an empty database, and serves the web app and the API."
