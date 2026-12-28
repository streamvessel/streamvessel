// Screenshot helper for the Stream Vessel Chrome extension.
//
// Launches a fresh-profile headed Chromium with the local extension-dev build,
// optionally pre-seeds chrome.storage.local, navigates to a hash route in a
// new tab, optionally clicks selectors / waits for state, then captures a
// screenshot.
//
// See .claude/skills/screenshot-extension/SKILL.md for usage examples.

import { chromium } from '@playwright/test';
import { parseArgs } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

const { values: opts } = parseArgs({
    options: {
        route:        { type: 'string', default: 's3-connections' },     // hash route name; "#/" is prepended automatically
        seed:         { type: 'string' },                                // JSON for chrome.storage.local.set
        click:        { type: 'string', multiple: true, default: [] },   // selectors to click in order
        'wait-for':   { type: 'string' },                                // selector to wait visible
        'wait-ms':    { type: 'string', default: '500' },                // settle delay before capture
        out:          { type: 'string', default: 'screenshot.png' },
        clip:         { type: 'string' },                                // "x,y,w,h" — viewport-relative crop
        viewport:     { type: 'string', default: '1280x800' },           // "WxH"
        'full-page':  { type: 'boolean', default: false },
    },
});

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_PATH = path.resolve(__dirname, '..', 'dist', 'extension-dev');

if (!existsSync(path.join(EXT_PATH, 'manifest.json'))) {
    console.error(`[screenshot] dist/extension-dev/manifest.json not found at ${EXT_PATH}`);
    console.error('[screenshot] Run `npx ng build --configuration extension-dev` first.');
    process.exit(1);
}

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
console.log(`[screenshot] Extension ID: ${extensionId}`);

// Normalize the route. Accept "welcome", "/welcome", "#/welcome", or the MSYS-
// mangled "#C:/Program Files/Git/welcome" (Git Bash munges any argument that
// starts with "/" into a Windows path). Always end up with a clean "/<name>".
const cleanRoute = '/' + opts.route.replace(/^#?\/?(?:[A-Za-z]:[\\/]Program Files[\\/]Git[\\/])?/, '');
const isWelcomeRoute = cleanRoute === '/welcome';
const seed = opts.seed ? JSON.parse(opts.seed) : {};
// Default: suppress welcome auto-open (the script opens its own tab). Don't
// set it when screenshotting the welcome route itself — the WelcomeComponent's
// markWelcomeShown() write is fine, we just don't want to pre-skip the boot
// flow conceptually.
if (seed.onboarding_welcome_shown === undefined && !isWelcomeRoute) {
    seed.onboarding_welcome_shown = true;
}

await worker.evaluate((s) => new Promise((resolve) => {
    globalThis.chrome.storage.local.set(s, () => resolve());
}), seed);

// background.js opens a welcome tab on first install (chrome.tabs.create after
// onInstalled). Close it so it doesn't pollute analytics / get in the way.
const autoWelcome = await ctx.waitForEvent('page', {
    timeout: 2000,
    predicate: (p) => p.url().includes('#/welcome'),
}).catch(() => null);
if (autoWelcome) await autoWelcome.close().catch(() => {});

const page = await ctx.newPage();
page.on('pageerror', (err) => console.log('[page-error]', err.message));

const [vw, vh] = opts.viewport.split('x').map(Number);
await page.setViewportSize({ width: vw, height: vh });

// Goto the hashed route in a fresh tab. Re-navigating an existing extension
// page to a different hash sometimes falls through to /notfound — opening a
// new tab directly at the target URL is reliable.
const targetUrl = `chrome-extension://${extensionId}/index.html#${cleanRoute}`;
await page.goto(targetUrl);
await page.waitForLoadState('domcontentloaded');

// Wait for the app shell to render before going further — otherwise we
// screenshot the boot-time blank page.
const bootSelector = isWelcomeRoute ? '.welcome-page' : '.layout-topbar';
await page.waitForSelector(bootSelector, { state: 'visible', timeout: 30000 });

if (opts['wait-for']) {
    console.log(`[screenshot] Waiting for: ${opts['wait-for']}`);
    await page.waitForSelector(opts['wait-for'], { state: 'visible', timeout: 10000 });
}

for (const sel of opts.click) {
    console.log(`[screenshot] Clicking: ${sel}`);
    await page.locator(sel).click();
    await page.waitForTimeout(200);
}

const settleMs = Number(opts['wait-ms']);
if (settleMs > 0) await page.waitForTimeout(settleMs);

const outPath = path.resolve(process.cwd(), opts.out);
const shotOpts = { path: outPath };
if (opts.clip) {
    const [x, y, w, h] = opts.clip.split(',').map(Number);
    shotOpts.clip = { x, y, width: w, height: h };
}
if (opts['full-page']) shotOpts.fullPage = true;

await page.screenshot(shotOpts);
console.log(`[screenshot] Saved ${outPath}`);

await ctx.close();
