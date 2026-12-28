---
name: screenshot-extension
description: Use when the user asks for a screenshot of the Stream Vessel Chrome extension UI — any page, any state, including states reached only by clicking through (e.g., the rate-prompt feedback step, the share popover, the welcome screen, a banner stack). Covers a Playwright-based CLI that pre-seeds chrome.storage.local.
---

# Taking screenshots of the extension UI

## Overview

The repo ships a reusable screenshot tool at `scripts/screenshot-extension.mjs` that:

- Launches a **fresh, ephemeral profile** with the local `dist/extension-dev` build (same Playwright pattern as `manual-extension-launch`, no interference with the user's installed Chrome).
- **Pre-seeds `chrome.storage.local`** via the service worker — drives the app into any state reachable through stored flags (welcome dismissed, first-bucket-listed, rate-prompt state, install timestamp, etc.) *before* the Angular app boots.
- Lands at the **default route** (`/s3-connections`, since SvModule's empty path is `S3ConnectionsComponent`). Optionally captures the **welcome screen** instead via `--route=welcome`.
- Optionally **waits for a selector** to appear, **clicks one or more selectors** in order (to reach states beyond the landing route), then captures a viewport screenshot, a clipped region, or a full-page screenshot.

The CLI flags cover ~90% of screenshot requests. For anything weirder (multi-page flows, capturing both before/after of an interaction, programmatic mock injection), write a small one-off `.mjs` file alongside the existing script — see the **One-off scripts** section below.

## Pass `--route` as the bare route name

The `--route` flag takes the route name **without** the `#/` prefix — pass `welcome`, `s3-explorer`, `s3-connections`, etc. The script prepends `#/` for you when building the target URL.

This sidesteps a Git Bash / MSYS pitfall: any CLI argument that contains an unescaped leading `/` (after a `#`, in the middle of a flag value, anywhere) is path-translated to a Windows path. `--route='#/welcome'` actually arrives at Node as `--route=#C:/Program Files/Git/welcome`. Single quotes don't help — it's the shell's argument layer, not quoting. Strip the prefix yourself.

Re-navigating an existing extension tab to a different hash also occasionally falls through to `/notfound` (the same routing race the e2e suite avoids by never doing this). The script opens a **fresh tab** at the target URL to dodge that.

## When to use

Whenever the user says any of:

- "Take a screenshot of …"
- "Show me what … looks like"
- "Run in browser and show me the … (banner / menu / page / popover / dialog / state)"
- "I see a regression in …" → screenshot to diagnose, then again to verify the fix

Not for a shot that needs **real S3 data** (populated explorer tree, file-search results, the editor on a real file, a presigned link, a scoped-connection breadcrumb): this CLI has no S3 backend. Use the `manual-extension-launch` skill, which seeds MiniStack.

## Build the dev extension first

The script reads `dist/extension-dev/`. If it's missing or stale you'll get the wrong screenshot.

```bash
npx ng build --configuration extension-dev
```

The script exits with a helpful message if `dist/extension-dev/manifest.json` is missing.

## Engagement UI requires a Web Store ID

This UI is the hosted service's own code (`src/app/cloud/`): a public checkout has none of it to screenshot.

The share button, rate prompt, and Help & feedback menu items all self-hide when the Web Store id is empty (see [[engagement-self-hide-when-no-store-id]]). `defaultEngagementSettings()` in `src/app/cloud/engagement/engagement-settings.ts` gives it only to the production extension, so the `extension-dev` build has none. To screenshot those features:

1. Temporarily edit `defaultEngagementSettings()` so the dev extension gets the id:

   ```ts
   chromeWebStoreId: extension ? PUBLISHED_EXTENSION_ID : '',
   ```

2. Build: `npx ng build --configuration extension-dev`.
3. Run the screenshot.
4. **Revert the settings file.** Do not commit it.

Tell the user you're doing this — it's a transient dev-only change.

## CLI quick reference

```bash
node scripts/screenshot-extension.mjs \
    --route=s3-connections \
    --seed='{"first_bucket_listed_at":1715000000000,"extension_install_at":1714500000000,"rate_prompt_state":"idle"}' \
    --click='[data-testid="rate-prompt-no"]' \
    --wait-for='[data-testid="rate-prompt-feedback-confirm"]' \
    --viewport=1280x800 \
    --clip="0,0,1280,160" \
    --out=feedback-step.png
```

| Flag | Purpose | Default |
|------|---------|---------|
| `--route` | Route name (no `#/` prefix). E.g. `welcome`, `s3-explorer`, `s3-connections`. | `s3-connections` |
| `--seed` | JSON object passed to `chrome.storage.local.set` **before** the page boots. Use this to drive features that gate on storage. | `{}` (welcome flag auto-set when route isn't `welcome`) |
| `--click` | Selector to click after navigation. **Repeatable** — pass `--click=A --click=B` to click in order. | none |
| `--wait-for` | Wait for selector to be visible before screenshot/click. | none |
| `--wait-ms` | Settle delay between the last action and the screenshot. | `500` |
| `--viewport` | `WxH` viewport size. | `1280x800` |
| `--clip` | `x,y,w,h` viewport-relative crop. Mutually exclusive with `--full-page`. | full viewport |
| `--full-page` | Capture the full scrollable page. | `false` |
| `--out` | Output path (relative to CWD). | `screenshot.png` |

`onboarding_welcome_shown` is auto-set to `true` in `--seed` unless `--route=welcome`. The background script's auto-opened welcome tab is always closed before the screenshot tab is opened, so it doesn't pollute analytics or compete for focus.

## Common recipes

### Topbar at rest (regression check)

```bash
node scripts/screenshot-extension.mjs \
    --clip="0,0,1280,120" \
    --out=topbar.png
```

### Welcome screen

```bash
node scripts/screenshot-extension.mjs --route=welcome --out=welcome.png
```

### S3 explorer

```bash
node scripts/screenshot-extension.mjs --route=s3-explorer --out=explorer.png
```

### Rate-prompt initial banner

`extension_install_at` must be ≥3 days old and `first_bucket_listed_at` truthy for the activation predicate to fire. Use Bash to compute timestamps at runtime:

```bash
NOW=$(node -e 'console.log(Date.now())')
FIVE_DAYS_AGO=$(node -e "console.log(Date.now() - 5*24*60*60*1000)")
node scripts/screenshot-extension.mjs \
    --seed="{\"first_bucket_listed_at\":$NOW,\"extension_install_at\":$FIVE_DAYS_AGO,\"rate_prompt_state\":\"idle\"}" \
    --wait-for='[data-testid="rate-prompt-banner"]' \
    --clip="0,0,1280,120" \
    --out=rate-initial.png
```

### Rate-prompt feedback step (after clicking "Not really")

```bash
NOW=$(node -e 'console.log(Date.now())')
FIVE_DAYS_AGO=$(node -e "console.log(Date.now() - 5*24*60*60*1000)")
node scripts/screenshot-extension.mjs \
    --seed="{\"first_bucket_listed_at\":$NOW,\"extension_install_at\":$FIVE_DAYS_AGO,\"rate_prompt_state\":\"idle\"}" \
    --wait-for='[data-testid="rate-prompt-no"]' \
    --click='[data-testid="rate-prompt-no"]' \
    --wait-ms=300 \
    --clip="0,0,1280,120" \
    --out=rate-feedback.png
```

### Share popover open

```bash
node scripts/screenshot-extension.mjs \
    --click='button.share-trigger' \
    --wait-for='.share-overlay__copy' \
    --wait-ms=300 \
    --out=share-popover.png
```

### Help & feedback menu (sidebar)

The sidebar starts collapsed — click the hamburger first.

```bash
node scripts/screenshot-extension.mjs \
    --click='button.layout-menu-button' \
    --wait-for='.layout-menu' \
    --wait-ms=300 \
    --clip="0,0,400,800" \
    --out=sidebar-menu.png
```

## After the screenshot

- Use the `Read` tool on the output PNG to view it inline.
- **Don't commit screenshot artifacts** (`*.png`). Build output (`dist/`) is gitignored, but this CLI writes `--out` relative to the current directory and is **not** covered — verify with `git status` before any commit, and if a PNG shows up, delete it.
- If you temporarily edited `environment.extension-dev.ts` for engagement UI, revert it now.

## One-off scripts (when the CLI isn't enough)

For flows that need things the CLI doesn't expose — multiple sequential screenshots in one run, capturing console logs, asserting GA4 events, working with multiple windows — write a focused `.mjs` next to the main script. Use the same launch pattern:

```js
import { chromium } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_PATH = path.resolve(__dirname, '..', 'dist', 'extension-dev');

const ctx = await chromium.launchPersistentContext('', {
    headless: false,
    args: [
        `--disable-extensions-except=${EXT_PATH}`,
        `--load-extension=${EXT_PATH}`,
        '--no-sandbox',
    ],
});

let [worker] = ctx.serviceWorkers();
if (!worker) worker = await ctx.waitForEvent('serviceworker');
const extensionId = new URL(worker.url()).host;

// ... custom flow ...

await ctx.close();
```

Delete the one-off after use — they're not durable artifacts.

## Why Playwright instead of `chrome.exe`?

Same reasons as the `manual-extension-launch` skill: bash-style path handling, MV3 + headless incompatibility, and conflicts with the user's running Chrome session. The Playwright Chromium binary is isolated and handles all the cross-platform quoting.

## Common mistakes

- **Building the wrong configuration.** The script loads `dist/extension-dev`. `pnpm run build-extension` (no `-dev`) produces `dist/extension` — the Web Store build, which carries live GA4 and OAuth credentials and is deliberately not what it captures from.
- **Forgetting to give the dev build a Web Store id when capturing engagement UI.** The button/banner won't render and you'll get a confusing empty topbar.
- **Not reverting the `engagement-settings.ts` edit.** Commit it by mistake and you've shipped a dev artifact. Always check `git status` and revert before any commit.
- **Passing `--route='#/welcome'` or `--route=/welcome`.** Git Bash translates any leading `/` argument segment to a Windows path before Node sees it (`--route=#/welcome` arrives as `--route=#C:/Program Files/Git/welcome`). The script tolerates and strips both, but the simplest correct form is the bare name: `--route=welcome`.
- **Using `--full-page` without realizing it scrolls.** Full-page renders the whole document height into one PNG, which for the S3 explorer can be huge. Use `--clip` or omit `--full-page` for normal viewport shots.

## File / system map

- `scripts/screenshot-extension.mjs` — the CLI screenshot script (dev build, no S3 backend).
- `scripts/manual-extension-launch.mjs` — sibling launcher (no screenshot, headed interactive).
- `e2e/fixtures/extension.ts` — Playwright fixture used by automated e2e; same launch pattern.
- `dist/extension-dev/` — build output the script reads. Produced by `npx ng build --configuration extension-dev` (one-shot) or `pnpm run build-extension-dev` (watch — never exits, so not usable as a script prereq).
