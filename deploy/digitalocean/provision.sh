#!/usr/bin/env bash
# Runs on the build Droplet (image.pkr.hcl): installs Docker, the server's files and its images.
# Nothing is started and no secret is made: every Droplet makes its own in `streamvessel setup`.
set -euo pipefail
: "${VERSION:?}"
export DEBIAN_FRONTEND=noninteractive

cloud-init status --wait
apt-get -qq update
apt-get -qq -o Dpkg::Options::=--force-confold full-upgrade
apt-get -qq install ca-certificates curl jq openssl ufw

install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
# shellcheck disable=SC1091
. /etc/os-release
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $VERSION_CODENAME stable" \
    > /etc/apt/sources.list.d/docker.list
apt-get -qq update
apt-get -qq install docker-ce docker-ce-cli containerd.io docker-compose-plugin

files=/root/streamvessel-files
install -m 0755 -d /opt/streamvessel
install -m 0644 "$files/compose.yaml" "$files/compose.override.yaml" "$files/Caddyfile" /opt/streamvessel/
echo "$VERSION" > /opt/streamvessel/version
install -m 0755 "$files/streamvessel" /usr/local/bin/streamvessel
install -m 0755 "$files/99-streamvessel" /etc/update-motd.d/99-streamvessel
rm -rf "$files"

# Settings that Compose insists on, only to read the image names.
cd /opt/streamvessel
env STREAMVESSEL_VERSION="$VERSION" APP_PASSWORD=x POSTGRES_PASSWORD=x PUBLIC_URL=x EMAIL_FROM=x SITE_HOST=x \
    sh -c 'touch .env && docker compose pull --quiet && rm .env'

# The first login starts the setup; later ones do not.
cat >> /root/.bashrc <<'BASHRC'
if [ -t 0 ] && [ ! -e /opt/streamvessel/.set-up ]; then streamvessel setup; fi
BASHRC

ufw limit ssh
ufw allow 80/tcp
ufw allow 443
ufw --force enable

# Docker makes a new one on each Droplet.
systemctl stop docker.socket docker containerd
rm -f /var/lib/docker/engine-id
# DigitalOcean's image check refuses its own agent in a submitted image.
apt-get -qq purge droplet-agent || true
apt-get -qq clean
