# Stream Vessel frontend

A file manager for S3-compatible storage you own, built with Angular and PrimeNG. One codebase
ships three ways: the web app, a Chrome extension and a Windows desktop app (Electron).

## Getting started

The package manager is pnpm, pinned in `package.json`. On a fresh clone:

```bash
corepack enable
pnpm install
pnpm start          # dev server on http://localhost:4200
```

The web build calls the backend under `/be`, which needs the Stream Vessel backend
and its nginx proxy running; `pnpm run start:docker` binds the dev server where that proxy can
reach it on Linux.

The scripts, the architecture and the conventions are in [`AGENTS.md`](AGENTS.md); the e2e
suites are described in [`e2e/README.md`](e2e/README.md) and the desktop app in
[`electron/README.md`](electron/README.md).

## Feature flags

Flags live under `features` in `src/environments/environment*.ts`. What each one gates, which
builds have it on, and how to turn one on for a single browsing session with a `?features=` URL
parameter: [`docs/feature-flags.md`](docs/feature-flags.md).
