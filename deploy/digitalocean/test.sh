#!/usr/bin/env bash
# Runs `streamvessel setup` and `sign-in-link` with stand-ins for docker, curl and getent, and checks
# the settings they write. Needs bash, jq and openssl; touches nothing outside a temporary directory.
set -euo pipefail
cd "$(dirname "$0")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin" "$work/app"

cat > "$work/bin/curl" <<'STUB'
#!/usr/bin/env bash
config=""
case " $* " in *" --config - "*) config="$(cat)" ;; esac
printf 'curl %s\n' "$*" >> "$WORK/calls"
case "$*" in
    *ipv4/address*) echo 203.0.113.7 ;;
    *metadata/v1/region*) echo nyc1 ;;
    *api.digitalocean.com*)
        if [[ $config == *good-token* ]]; then
            echo '{"key":{"access_key":"DO00ACCESS","secret_key":"spaces/secret+key"}}'
        else
            echo '{"id":"Unauthorized","message":"Unable to authenticate you"}'
        fi ;;
    *digitaloceanspaces.com*)
        [[ $config == *"DO00ACCESS:spaces/secret+key"* ]] || exit 22
        for region in ${BUCKETS_IN:-}; do
            [[ $* != *"https://$region."* ]] || { echo '<Buckets><Bucket><Name>photos</Name></Bucket></Buckets>'; exit; }
        done
        echo '<Buckets/>' ;;
    *otp/request*) touch "$WORK/link-asked" ;;
esac
STUB
cat > "$work/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf 'docker %s\n' "$*" >> "$WORK/calls"
case "$*" in
    *" up "*) cp "$STREAMVESSEL_DIR/.env" "$WORK/env-of-start-$(grep -c ' up ' "$WORK/calls")" ;;
    *" logs "*)
        echo 'INFO Owner storage connected: https://fra1.digitaloceanspaces.com, buckets whose CORS was not set: []'
        if [ -e "$WORK/link-asked" ]; then
            echo 'INFO [email] to=owner@example.com subject=Your Stream Vessel sign-in link from=x'
            echo '<a href="https://files.example.com/login/verify#token=owners">Sign in</a>'
            echo 'INFO [email] to=friend@example.com subject=Your Stream Vessel sign-in link from=x'
            echo '<a href="https://files.example.com/login/verify#token=friends">Sign in</a>'
        fi ;;
esac
STUB
# shellcheck disable=SC2016 # the stand-in expands $2
printf '#!/bin/sh\necho "203.0.113.7 STREAM $2"\n' > "$work/bin/getent"
chmod +x "$work"/bin/*
export WORK="$work" PATH="$work/bin:$PATH" STREAMVESSEL_DIR="$work/app" STREAMVESSEL_PAUSE=0

check() { # check DESCRIPTION COMMAND...
    local what="$1"
    shift
    "$@" || { echo "FAILED: $what"; cat "$work/output"; exit 1; }
}
absent() { ! grep -qF -- "$1" "$2"; }
start() {
    rm -f "$work"/calls "$work"/env-of-start-* "$work/link-asked"
    printf '%s\n' "$@" | files/streamvessel setup > "$work/output" 2>&1 \
        || { echo "FAILED: setup"; cat "$work/output"; exit 1; }
}
env_file="$work/app/.env"
touch "$work/app/compose.yaml"
echo 1.2.3 > "$work/app/version"

# A first setup: a mistyped domain, no email service, Spaces with buckets in two regions.
export BUCKETS_IN="fra1 nyc3"
start https://files.example.com Files.example.com Owner@example.com 3 good-token
check "the address" grep -qx "PUBLIC_URL='https://files.example.com'" "$env_file"
check "strangers cannot sign up" grep -qx "APP_SIGN_UP_ENABLED='false'" "$env_file"
check "the owner" grep -qx "APP_OWNER_EMAIL='owner@example.com'" "$env_file"
check "the first start has every region with buckets" grep -qx \
    "APP_OWNER_STORAGE_ENDPOINTS='https://nyc3.digitaloceanspaces.com,https://fra1.digitaloceanspaces.com'" "$work/env-of-start-1"
check "the first start has the key" grep -qx "APP_OWNER_STORAGE_SECRET_KEY='spaces/secret+key'" "$work/env-of-start-1"
check "the second start has no key" absent APP_OWNER_STORAGE "$work/env-of-start-2"
check "the token is nowhere on disk" absent good-token "$env_file"
check "no secret on a command line" absent "secret+key" "$work/calls"
check "no token on a command line" absent good-token "$work/calls"
check "the owner's own link, not another's" grep -q 'verify#token=owners' "$work/output"
check "only root reads the settings" test "$(stat -c %a "$env_file")" = 600

# Again, keeping every answer but the email service: the keys stay, and a refused token does no harm.
password="$(grep APP_PASSWORD "$env_file")"
start "" "" 1 noreply@example.com resend-key bad-token
check "the same encryption key" grep -qxF "$password" "$env_file"
check "Resend" grep -qx "APP_EMAIL_PROVIDER='resend'" "$env_file"
check "DigitalOcean's reason is shown" grep -q 'Unable to authenticate you' "$work/output"
check "no storage without a key" absent APP_OWNER_STORAGE "$env_file"

# No buckets anywhere: a region that has Spaces is offered, since nyc1 has none.
BUCKETS_IN="" start "" "" 2 "" smtp.example.com "" user 'pa$$ #word' good-token ""
check "a default region" grep -qx "APP_OWNER_STORAGE_ENDPOINTS='https://nyc3.digitaloceanspaces.com'" "$work/env-of-start-1"
check "the port that is not blocked" grep -qx "APP_EMAIL_SMTP_PORT='2525'" "$env_file"
check "a password with special characters" grep -qxF "APP_EMAIL_SMTP_PASSWORD='pa\$\$ #word'" "$env_file"

echo "streamvessel setup writes the settings it should."
