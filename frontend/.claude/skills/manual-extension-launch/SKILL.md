---
name: manual-extension-launch
description: Use when the user asks to launch the Stream Vessel Chrome extension in a real browser for manual testing — fresh profile, loaded extension, welcome flow visible. Covers the Playwright-based launcher script and explains why direct `chrome.exe` invocation does not work reliably on Windows.
---

# Manually launching the extension in a fresh-profile browser

## Overview

The repo ships a one-shot launcher at `scripts/manual-extension-launch.mjs` that opens a headed Chromium instance with:

- A **fresh, ephemeral user-data dir** (no cookies, no history, no synced extensions)
- The local `dist/extension-dev` build (development configuration) loaded as an unpacked extension
- The MV3 service worker booted and the welcome tab open

It uses Playwright's `chromium.launchPersistentContext('')` (empty profile string = ephemeral profile in a temp dir Playwright manages). The Chromium binary that ships with `@playwright/test` handles Windows path quoting for us, which is why this approach works where a direct `chrome.exe` invocation does not.

## When to use

- "Build and run the extension so I can click around"
- "Open a fresh Chrome with the extension loaded"
- "Test the welcome flow / first-install behavior manually"
- After making a change you want to eyeball before committing or releasing

Do NOT use this for automated verification — that's what `pnpm run e2e:extension` is for. The launcher is for human-in-the-loop inspection.

## Quick reference

```bash
npx ng build --configuration extension-dev   # one-shot, produces dist/extension-dev/
node scripts/manual-extension-launch.mjs     # opens headed Chromium, logs ext ID + welcome URL
```

Against the **production** backend instead — the only way to exercise real sign-in:

```bash
pnpm run build-extension                     # produces dist/extension/
node scripts/manual-extension-launch.mjs --prod
```

The launcher prints the extension ID and the `chrome-extension://<id>/index.html#/welcome` URL on startup. Run it as a backgrounded shell command so the browser stays open while you continue the conversation; the script exits when the user closes the Chromium window.

## Pre-seeding state for ready-to-test launches

A fresh profile has empty `chrome.storage.local`, so the user lands on the welcome flow with no saved S3 connections and has to enter credentials by hand. For most manual-testing sessions that's friction — bypass it with the flags below.

### Pre-seed a MiniStack connection (one-liner)

```bash
node scripts/manual-extension-launch.mjs --seed-ministack
```

What this does, in order:

1. **Brings up MiniStack** if it's not already running — `docker compose -f e2e/docker-compose.yml up -d ministack`, waits for `/_localstack/health` to return 200. Skipped if MiniStack already responds. Errors out if Docker isn't available.
2. **Seeds the bucket** by running `.claude/skills/manual-extension-launch/seed-ministack-data.mjs` — creates `manual-search-bucket` with 30 curated keys (deep folders, folder placeholders, glob-character filenames) + 1,250 archive keys for "Load next 1,000" pagination. Idempotent.
3. **Launches Chromium** with the dev extension loaded.
4. **Writes a MiniStack connection** to `chrome.storage.local` via the extension's service worker: one `S3C_<uuid>` entry, plus `onboarding_welcome_shown: true`, `first_bucket_listed_at: <now>`, `extension_install_at: <now>` so the welcome flow + first-bucket toast don't fire.
5. **Opens a tab** at `chrome-extension://<id>/index.html#/s3-explorer/<connectionId>` — the `:connectionId` route param tells the bucket-selector to load that connection and auto-pick the first bucket. User lands on the populated explorer, ready to test.

The connection name is "MiniStack (manual)". The user does nothing besides closing the window when done.

### The seed script as a standalone tool

If MiniStack already has stale data and you want to refresh it without restarting the browser:

```bash
node .claude/skills/manual-extension-launch/seed-ministack-data.mjs
```

Then refresh the explorer tab in the browser — the bucket-selector will retry `ListBuckets`.

### Teardown

```bash
docker compose -f e2e/docker-compose.yml down
```

The launcher does NOT shut down MiniStack on browser close — leave it running across sessions or stop it manually. The Chromium temp profile is cleaned up by Playwright when the user closes the window.

## Which build, and which backend it talks to

The two builds differ in more than optimisation, and picking the wrong one wastes a session:

| Build | Backend it calls | Use it for |
|---|---|---|
| `dist/extension-dev` | `http://localhost:8080` | Everything local. Needs the server running — see the `manual-backend-launch` skill. |
| `dist/extension` | `https://app.streamvessel.com` | Sign-in and anything that needs real account data. |

A dev build with no local backend fails every account call against `localhost:8080`, which reads as
"login is broken" when it is only pointed somewhere nothing is listening.

## Signing in during manual testing

The shipped extension offers sign-in, so manual sessions usually need it to work.

**Email codes work in any build** — they need no OAuth callback.

**Google and GitHub only work when the build carries the published extension id.** Chrome derives an
unpacked extension's id from its load path, and the server allowlists exactly one callback per id
(`app.chrome-extension.ids` -> `https://<id>.chromiumapp.org/`, compared by string equality — a
prefix match would accept `…chromiumapp.org.evil.com`). A path-derived id is not on that list, so the
backend refuses before Google is ever reached.

`--prod` handles this, where the checkout has the hosted service's own code (`src/app/cloud/`, which
the public repository replaces with an empty module; there the script stops and says so). It runs
`prepare-local-build.mjs`, which edits the build output to

1. add the Web Store item's **public key** to `manifest.json`, so Chrome derives the published id
   (`fojhedlcgokkpmmggbfjhmglhmikoaae`) instead of a path-derived one, and
2. **turn GA4 off** — `pnpm run build-extension` writes the live measurement id into the build, so an
   unpatched local run reports into the production property.

Both edits are to `dist/`, never `src/`. That is deliberate: the e2e suite builds two extension
copies that must keep distinct ids, and neither the key nor a disabled GA4 belongs in the artifact
uploaded to the Web Store. **A rebuild wipes both**, which is why the launcher reapplies them on
every `--prod` start rather than trusting anyone to remember.

Run it by hand against any build directory:

```bash
node .claude/skills/manual-extension-launch/prepare-local-build.mjs dist/extension
```

It is idempotent, and it **fails loudly rather than guessing**: if the key stops deriving the id in
`PUBLISHED_EXTENSION_ID` (`src/app/cloud/engagement/published-extension-id.ts`), or the GA4 object in the bundle is not found exactly once, it exits non-zero and
changes nothing. A silent no-op there would send a local session's analytics to the live property
with nothing on screen to show for it.

Two consequences worth knowing:

- **Through the launcher, storage is still empty.** `chrome.storage` is keyed by profile *and*
  extension id, and the launcher opens an ephemeral profile, so a matching id carries nothing over
  from your everyday Chrome. Expect the connections list to start empty; `--seed-ministack` is how
  you arrive at a populated explorer.
- **Loading the prepared build into your own Chrome profile costs you the Web Store install's
  connections.** Two extensions cannot share an id, so that copy has to go first — and Chrome wipes
  an extension's `chrome.storage.local` when it is removed, taking the saved connections with it.
  Matching ids does not rescue them: the prepared build starts empty either way. **Export the
  connections from the connections screen before uninstalling**, and import them afterwards if you
  want them back. Prefer the launcher, which leaves your everyday profile alone.

If you would rather not touch the build at all, the alternative is to add your path-derived id to
`app.chrome-extension.ids` on the server you sign in to (it is comma-separated). That
needs a redeploy, so prefer the key.

## Step-by-step

### 1. Build the extension

```bash
npx ng build --configuration extension-dev   # one-shot dev build
```

This emits `dist/extension-dev/` with `manifest.json`, `background.js`, `content-script.js`, the bundled Angular app (`index.html`, `main.*.js`, `polyfills.*.js`, etc.), and assets. The launcher reads from this directory — if it's missing or stale, the user will see an old build (or nothing).

For an iterative loop, prefer `pnpm run build-extension-dev` (watch mode against the same `dist/extension-dev/` output) in a second terminal; the launcher reloads on every browser restart.

### 2. Run the launcher in the background

```bash
node scripts/manual-extension-launch.mjs
```

Always run this with `run_in_background: true` (or shell `&`). The script blocks until the user closes the Chromium window, so foreground execution would hang the conversation.

The script logs three lines that you should surface to the user:

```
[manual-launch] Extension path: <checkout>\dist\extension-dev
[manual-launch] Extension ID: <16-char id>
[manual-launch] Welcome URL: chrome-extension://<id>/index.html#/welcome
```

The extension ID is generated from the unpacked path; it's stable across runs as long as the path doesn't change.

### 3. Tell the user what to look for

If the welcome tab doesn't auto-open (rare — `background.js` calls `chrome.tabs.create` on `onInstalled`), give them the welcome URL above. Also remind them they can verify the extension is loaded at `chrome://extensions` (Developer mode toggle visible in the new fresh profile).

### 4. Cleanup

The browser closes when the user closes the Chromium window. The temp profile dir is cleaned up by Playwright. No teardown needed.

## What the launcher does (and why)

```js
import { chromium } from '@playwright/test';
const ctx = await chromium.launchPersistentContext('', {
    headless: false,                                  // MV3 extensions don't run headless
    args: [
        `--disable-extensions-except=${EXT_PATH}`,    // belt-and-suspenders
        `--load-extension=${EXT_PATH}`,               // load our unpacked build
        '--no-sandbox',                                // matches e2e fixture; needed in some envs
    ],
});
let [worker] = ctx.serviceWorkers();
if (!worker) worker = await ctx.waitForEvent('serviceworker');   // wait for SW to boot
const extensionId = new URL(worker.url()).host;                  // extract <ext-id>
```

Key invariants:
- **Empty string profile path** = ephemeral temp dir. Pass any other path and you'd reuse a profile across runs (defeats "fresh profile").
- **`headless: false`** is mandatory. MV3 service workers don't run in Playwright's headless modes; the welcome tab won't open and the extension won't function. CI uses `xvfb-run` for the same reason.
- **Wait for the service worker** before reading `extensionId` — `ctx.serviceWorkers()` is empty for the first ~100ms after launch.

## Why not invoke `chrome.exe` directly?

Tried and it does not work reliably on Windows from a MINGW/Cygwin bash shell:

- Bash-style paths (`/tmp/...`, `/c/...`) get passed to `chrome.exe` literally; Chrome rejects them or silently falls back to the default profile, ignoring `--load-extension`.
- `cygpath -w` converts to backslash paths but the resulting `chrome.exe --load-extension="C:\...\dist\extension-dev"` still failed to surface the extension in the new window during the v1.1.0 manual-test session.
- Even when the binary launches, the user's existing Chrome session can interfere — multiple `chrome.exe` processes share state and the new window may attach to the wrong profile.

Playwright's `chromium.launchPersistentContext` sidesteps all of this: it spawns a separate Chromium binary (`@playwright/test`'s bundled build) with its own profile, doesn't touch the user's installed Chrome, and handles path quoting cross-platform.

If the launcher script is unavailable for some reason, prefer Playwright's API in a one-off Node script over invoking `chrome.exe` directly.

## Common mistakes

- **Forgetting to build first.** `dist/extension-dev/` is gitignored. If `ng build --configuration extension-dev` (or the watch-mode equivalent) hasn't run on this branch yet, the launcher will fail with a manifest-not-found error or load a stale build. Always check `dist/extension-dev/manifest.json` exists.
- **Loading the production build without preparing it.** `dist/extension` (no `-dev`) is the
  Web-Store-bound build: it talks to the production backend and carries the live GA4 id. Running it
  is legitimate — it is the only way to test sign-in — but go through `--prod`, which stamps the
  published id and disables GA4 first. Loading that directory by hand does neither.
- **Running the launcher in the foreground.** It blocks until the browser closes. Always use `run_in_background: true`.
- **Killing all Chrome processes to "clean up" before launching.** Don't — the launcher uses a separate Chromium binary and doesn't conflict with the user's open Chrome. `taskkill //F //IM chrome.exe` would disrupt the user's other sessions and is unnecessary.
- **Using `headless: true` to "make it faster".** MV3 extensions silently fail to load. The welcome tab never opens. Always `headless: false`.

## File / system map

- `scripts/manual-extension-launch.mjs` — the launcher. Mirrors the pattern in `e2e/fixtures/extension.ts` minus the auto-close + GA4 routing.
- `.claude/skills/manual-extension-launch/prepare-local-build.mjs` — stamps the published extension id into a built manifest and turns GA4 off. Run automatically by `--prod`.
- `e2e/fixtures/extension.ts` — Playwright fixture used by automated e2e tests; the same `launchPersistentContext` pattern, same args.
- `dist/extension-dev/` — build output the launcher loads. Produced by `ng build --configuration extension-dev` (one-shot) or `pnpm run build-extension-dev` (watch).
- `package.json` → `build-extension-dev` script (watch-mode dev build).
