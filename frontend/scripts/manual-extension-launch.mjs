// Launches the built extension in a headed Chromium so the welcome flow can
// be inspected manually. Uses the same launchPersistentContext pattern as
// e2e/fixtures/extension.ts (proven to load MV3 extensions reliably) but does
// not close the context — leave the window open until the operator quits.
//
// Loads dist/extension-dev so manual exploration runs against the development
// configuration. Build via `ng build --configuration extension-dev` (one-shot)
// or `pnpm run build-extension-dev` (watch mode, leave running in a second terminal).
//
// Flags:
//   --seed-ministack   Pre-seed chrome.storage.local with a MiniStack connection
//                      (http://127.0.0.1:4566, e2e creds) so the connections list
//                      isn't empty on first launch. Also marks the welcome flow
//                      as already shown.
//   --prod             Load dist/extension instead, the build that talks to the
//                      production backend — the only way to exercise sign-in against
//                      real accounts. Runs prepare-local-build.mjs first, which gives
//                      the build the published extension id (provider sign-in is
//                      allowlisted by id) and turns GA4 off.
//   --features=A,B     Turn feature flags on for the session, as the ?features
//                      parameter does. Use -NAME to turn one off.
import { chromium } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import http from 'node:http';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const useProdBuild = process.argv.includes('--prod');
const EXT_PATH = path.resolve(REPO_ROOT, useProdBuild ? 'dist/extension' : 'dist/extension-dev');
const COMPOSE_FILE = path.resolve(REPO_ROOT, 'e2e/docker-compose.yml');
const SEED_SCRIPT = path.resolve(REPO_ROOT, '.claude/skills/manual-extension-launch/seed-ministack-data.mjs');
const PREPARE_SCRIPT = path.resolve(REPO_ROOT, '.claude/skills/manual-extension-launch/prepare-local-build.mjs');

const seedMinistack = process.argv.includes('--seed-ministack');
const features = process.argv.find(a => a.startsWith('--features='))?.slice('--features='.length);
// The app stores the override for the session on first read, so it only has to be on the
// URL of the tab the launcher opens.
const featureQuery = features ? `?features=${encodeURIComponent(features)}` : '';

async function isMinistackReady() {
    return new Promise(resolve => {
        const req = http.get('http://127.0.0.1:4566/_localstack/health', res => {
            res.resume();
            resolve(res.statusCode === 200);
        });
        req.on('error', () => resolve(false));
        req.setTimeout(1500, () => { req.destroy(); resolve(false); });
    });
}

async function waitForMinistack(timeoutMs = 60_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (await isMinistackReady()) return true;
        await new Promise(r => setTimeout(r, 1000));
    }
    return false;
}

async function ensureMinistackAndSeed() {
    if (await isMinistackReady()) {
        console.log('[manual-launch] MiniStack already running.');
    } else {
        console.log('[manual-launch] Starting MiniStack via docker compose…');
        // Named, not the whole file: it also holds the WebDAV server for the e2e suite,
        // and bringing that up publishes a second port this script has no use for — one
        // already in use fails the `up` as a whole, so MiniStack would never start and the
        // error below would blame Docker.
        const r = spawnSync('docker', ['compose', '-f', COMPOSE_FILE, 'up', '-d', 'ministack'], {
            stdio: 'inherit',
        });
        if (r.status !== 0) {
            console.error('[manual-launch] docker compose up failed (exit ' + r.status + '). Is Docker running?');
            process.exit(1);
        }
        if (!await waitForMinistack()) {
            console.error('[manual-launch] MiniStack did not become healthy within 60s.');
            process.exit(1);
        }
        console.log('[manual-launch] MiniStack ready.');
    }

    console.log('[manual-launch] Seeding bucket data…');
    const s = spawnSync('node', [SEED_SCRIPT], { stdio: 'inherit' });
    if (s.status !== 0) {
        console.error('[manual-launch] Seed script failed (exit ' + s.status + ').');
        process.exit(1);
    }
}

if (seedMinistack) {
    await ensureMinistackAndSeed();
}

// The production build is unusable for sign-in until it carries the published extension
// id, and unsafe to run until GA4 is off. Both are edits to build output, so they have to
// be reapplied after every rebuild — doing it here means nobody has to remember.
if (useProdBuild) {
    const prepared = spawnSync('node', [PREPARE_SCRIPT, EXT_PATH], { stdio: 'inherit' });
    if (prepared.status !== 0) {
        console.error('[manual-launch] Could not prepare the production build (exit ' + prepared.status + ').');
        process.exit(1);
    }
}

const ctx = await chromium.launchPersistentContext('', {
    headless: false,
    // viewport: null makes the page track the real OS window instead of taking
    // Playwright's default 1280x720 emulation override. With the override in
    // place the page keeps rendering at 1280x720 no matter how the window is
    // resized: Chrome scales it to fit, the scaled content ends up marginally
    // taller than the window, and a *window* scrollbar appears that has nothing
    // to do with the app's own layout. Maximizing made it obvious — the page
    // stopped short of the window's right edge with dead space beside it.
    // Manual testing has to reflect real window geometry, so: no override.
    viewport: null,
    args: [
        `--disable-extensions-except=${EXT_PATH}`,
        `--load-extension=${EXT_PATH}`,
        '--no-sandbox',
        // Belt-and-braces with the GA4 switch prepare-local-build.mjs flips: whatever a
        // build carries, nothing from a manual session can reach the live property.
        '--host-resolver-rules=MAP www.google-analytics.com ~NOTFOUND',
        // With viewport: null Playwright no longer sizes the window, so ask
        // Chrome for a usable one up front.
        '--window-size=1600,1000',
    ],
});

console.log('[manual-launch] Extension path:', EXT_PATH);

let [worker] = ctx.serviceWorkers();
if (!worker) worker = await ctx.waitForEvent('serviceworker');
const extensionId = new URL(worker.url()).host;
console.log('[manual-launch] Extension ID:', extensionId);

let seededConnectionId = null;
if (seedMinistack) {
    seededConnectionId = randomUUID();
    const connection = {
        connectionId: seededConnectionId,
        connectionName: 'MiniStack (manual)',
        type: 'local',
        accessKey: 'e2e-access-key',
        secretKey: 'e2e-secret-key-e2e',
        serviceEndpoint: 'http://127.0.0.1:4566',
        region: 'us-east-1',
        pathStyle: true,
        bucketList: '',
        assumeRole: false,
    };
    const storage = {
        [`S3C_${seededConnectionId}`]: connection,
        'onboarding_welcome_shown': true,
        'first_bucket_listed_at': Date.now(),
        'extension_install_at': Date.now(),
    };
    await worker.evaluate((data) => new Promise((resolve) => {
        globalThis.chrome.storage.local.set(data, () => resolve());
    }), storage);
    console.log('[manual-launch] Seeded MiniStack connection:', seededConnectionId);

    // Open the explorer directly. The :connectionId route param tells
    // bucket-selector to load this connection and auto-pick the first bucket
    // (manual-search-bucket), so the user lands on the explorer with data
    // ready instead of an empty connections list.
    const explorerUrl =
        `chrome-extension://${extensionId}/index.html#/s3-explorer/${seededConnectionId}${featureQuery}`;
    const page = await ctx.newPage();
    await page.goto(explorerUrl);
    console.log('[manual-launch] Explorer URL:', explorerUrl);
} else {
    const welcomeUrl =
        `chrome-extension://${extensionId}/index.html#/welcome${featureQuery}`;
    // The tab the extension opens for itself carries no parameters, so the flags need
    // one of their own; without them that tab is the whole story.
    if (featureQuery) {
        await (await ctx.newPage()).goto(welcomeUrl);
    }
    console.log('[manual-launch] Welcome URL:', welcomeUrl);
}
console.log('[manual-launch] Browser is open. Close the Chromium window to exit.');

ctx.on('close', () => {
    console.log('[manual-launch] Context closed; exiting.');
    process.exit(0);
});
