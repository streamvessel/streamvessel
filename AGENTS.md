# AGENTS.md

Stream Vessel is a file manager for storage the user already owns. [`README.md`](README.md) says
what it does and how to build it.

## Map

- [`frontend/`](frontend) — the Angular app. One codebase builds the web app, the Chrome
  extension and the Electron desktop app (`frontend/electron/`). Read
  [`frontend/AGENTS.md`](frontend/AGENTS.md) before working there.
- [`backend/`](backend) — the Spring Boot server: accounts, stored connections, the API the web
  app calls, and the MCP server. Read [`backend/AGENTS.md`](backend/AGENTS.md) before working
  there.
- [`deploy/digitalocean/`](deploy/digitalocean) — the DigitalOcean Marketplace image. Read its
  [`README.md`](deploy/digitalocean/README.md) before working there.
- The root holds the licensing and project files and `.github/`.

## Rules for everywhere

- **No issue or pull request numbers** in code, comments or docs: the history starts fresh, so
  they lead nowhere. Say in words what the reference would have explained. CI enforces this
  (`.github/scripts/check-issue-references.py`); a false positive goes in its allowlist.
- **Contributions are issues only** ([`CONTRIBUTING.md`](CONTRIBUTING.md)): never ask an outside
  contributor for a pull request; point them to an issue.
- **Licenses are marked by place, not by header.** `REUSE.toml` puts everything under
  `AGPL-3.0-only`, so an ordinary new file needs no SPDX header. Enterprise code and copied
  third-party files are the exceptions: follow [`LICENSE.md`](LICENSE.md) and the comments in
  `REUSE.toml` (an `ee/` directory needs a `REUSE.toml` of its own). CI runs
  `reuse lint`.
- **Nothing private.** No secrets, real hosts, production settings or links into private
  repositories or trackers, in files or in commit messages. Examples use placeholders.
- **Guardrails** (`.github/workflows/guardrails.yml`) scan every pull request for secrets, unsafe
  workflows, Dockerfiles and migrations, known vulnerabilities it adds, and Semgrep findings it
  adds. Fix a finding; accept one only where that tool's config or an inline comment gives the
  reason.
- **Git worktrees** go under `.worktrees/` at the repository root.

## Cutting a community release

A `v*` tag runs `.github/workflows/release.yml`; its header says what it publishes. The Docker
image is public as soon as the workflow pushes it (`latest` included, unless a pre-release); the
extension and the desktop apps wait in a draft GitHub Release.

1. Set `frontend/electron/package.json`'s version to the release's on `main`, and wait for CI to
   be green. The workflow fails when the tag does not match it. Tag only commits on `main`.
2. Tag and push: `git tag v1.2.3 && git push origin v1.2.3`. A tag with a pre-release suffix
   (`v1.2.3-rc.1`) is published as a pre-release.
3. When the workflow is green, install the Windows app and start the Linux one from the
   draft once, then publish the draft by hand. Installed desktop apps update to the latest published release, so leave a
   pre-release marked as one and never set it as latest.

Do not move or reuse a tag; release a new version instead.
