# Enterprise code

The web app's half of a storage provider's dedicated install: the provider's branding, signing in
through its console, and the `/open` links its console opens a bucket with. Its e2e specs are in
`e2e/ee/`. And the choice of everyone's recordings on Zoom and Webex: the company kind in the connect
dialog, and whose recordings an archive copies (`company-recordings/`).

Both folders are under the **Stream Vessel Enterprise License** (`LICENSE_ENTERPRISE` at this
repository's root), not the AGPL.

**Only `src/app/editions.ts` imports from here.** Everything else builds, tests and runs with the two
folders deleted: `pnpm run build-community` and `pnpm run test:community`. How the parts plug in:
`src/app/ee/docs/dedicated-install.md`.
