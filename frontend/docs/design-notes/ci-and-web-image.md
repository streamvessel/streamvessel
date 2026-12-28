# CI guardrails

The checks on every pull request that need no build. The files under `.github/` and
`.betterleaks.toml` are at the repository's root. The image that carries the web build is the root
`Dockerfile`'s, with the server in it.

`.github/workflows/guardrails.yml` runs pinned binaries (`.github/guardrails/install.sh`, version
and SHA-256 per tool) on every pull request, Markdown-only ones included, without installing
`node_modules`. Those that cover the frontend:

- **jactionlint** over the workflows, composite actions and `dependabot.yml`. Every `uses:` is a
  full commit SHA with its version in a comment (Dependabot updates both), and `actions/checkout`
  takes `persist-credentials: false` unless a later step needs the token. A deliberate exception
  is a `# jactionlint ignore=<rule>` comment with its reason.
- **Betterleaks** over the tree and over the pull request's commits. `.betterleaks.toml` quiets
  only the generic keyword rules for fixtures; a value public by design (the GA4 `apiSecret`, the
  community manifest key) carries `gitleaks:allow` on its own line. Provider rules fire everywhere.
- **OSV-Scanner** over `pnpm-lock.yaml`, failing only on vulnerabilities the pull request adds
  (`.github/guardrails/new-vulns.py`); the known ones are listed in the job summary. An advisory
  that matches a version already fixed (OSV lists no fix for a package that left npm, as SheetJS
  did) goes in `osv-scanner.toml` with the version it was checked against.
- **Semgrep** `p/default` (a pinned Docker image), failing only on findings the pull request
  adds. A reviewed false positive carries `nosemgrep: <rule-id>` on the flagged line or the line
  above it, under a `// Security:` line saying why it is safe.
