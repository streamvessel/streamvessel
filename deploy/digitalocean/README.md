# DigitalOcean Marketplace image

A Droplet 1-Click App: a snapshot with Docker, the community image, PostgreSQL and Caddy. The user's
guide is [`docs/digitalocean.md`](../../docs/digitalocean.md).

| File | What it is |
|---|---|
| `files/streamvessel` | The command on the Droplet: `setup` and `sign-in-link` |
| `files/compose.override.yaml`, `files/Caddyfile` | HTTPS in front of the repository's `compose.yaml` |
| `files/99-streamvessel` | The message shown at login |
| `provision.sh` | Installs all of it on the build Droplet |
| `image.pkr.hcl`, `build-image.sh` | The Packer build |
| `test.sh` | Tests the command with stand-ins for Docker and DigitalOcean; CI runs it |

Rules a change must keep:

- **No secret in the image.** Every Droplet makes its own `APP_PASSWORD` and database password in
  `streamvessel setup`.
- **The API token is never written to disk, and no key goes on a command line.** `curl` reads both
  from its standard input.
- **The Spaces key leaves `.env` after the first start.** The server has it encrypted by then.
- `streamvessel` reads the server's log for `Owner storage connected`, `Owner storage not connected`
  and the sign-in email. Changing those lines in the server means changing them here.

## Build it

The release's image must be public on the GitHub Container Registry first. Then, with
[Packer](https://developer.hashicorp.com/packer) installed:

```bash
git checkout v1.2.3
export DIGITALOCEAN_TOKEN=...   # may create Droplets and snapshots
deploy/digitalocean/build-image.sh 1.2.3
```

It runs a small Droplet for a few minutes, which costs a few cents, and leaves a snapshot named
`streamvessel-1.2.3-<time>`. The build ends with DigitalOcean's own check and fails when the image
would be refused.

## Try it

Create a 2 GB Droplet from the snapshot, point a test domain to it, log in and answer the setup. Check
that the sign-in link works, that a Spaces bucket is listed, and that a file uploads and downloads.

## Submit it

1. Once: apply at [marketplace.digitalocean.com/vendors](https://marketplace.digitalocean.com/vendors)
   for access to the Vendor Portal.
2. In the [Vendor Portal](https://cloud.digitalocean.com/vendorportal), create a Droplet 1-Click App and
   choose the snapshot. Set the minimum size to 2 GB of memory.
3. Software to list: Stream Vessel (AGPL-3.0-only, with Enterprise features that are off by default
   under their own license), PostgreSQL, Caddy, Docker.
4. For each release, build a new snapshot and submit it as a new version.
