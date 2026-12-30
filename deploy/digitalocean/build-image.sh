#!/usr/bin/env bash
# Builds the DigitalOcean Marketplace image of a published release. Needs Packer and
# DIGITALOCEAN_TOKEN, and runs a small Droplet for a few minutes.
#
#   git checkout v1.2.3 && deploy/digitalocean/build-image.sh 1.2.3
set -euo pipefail
cd "$(dirname "$0")"
version="${1:?usage: build-image.sh VERSION}"
: "${DIGITALOCEAN_TOKEN:?set DIGITALOCEAN_TOKEN}"

# github.com/digitalocean/marketplace-partners, pinned: these run as root in the image we publish.
commit=fb9f872e7ade13b530da5ef2b7a3e7938c0f3774
mkdir -p marketplace-scripts
for script in 90-cleanup.sh 99-img-check.sh; do
    curl -fsSL "https://raw.githubusercontent.com/digitalocean/marketplace-partners/$commit/scripts/$script" \
        -o "marketplace-scripts/$script"
done
sha256sum --check marketplace-scripts.sha256

packer init image.pkr.hcl
packer build -var "version=$version" image.pkr.hcl
