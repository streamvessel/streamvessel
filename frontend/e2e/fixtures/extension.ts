import { test as base, chromium, expect as pwExpect, type BrowserContext, type Page } from '@playwright/test';
import path from 'node:path';
import { resetExtensionStorage, setExtensionStorage } from '../helpers/extension-storage';
import { blockGa4 } from '../helpers/ga4-route';
import { defaultGitHubStubState, installGitHubStub, type GitHubStub } from '../helpers/github-stub';
import { defaultWebDavStubState, installWebDavStub, type WebDavStub } from '../helpers/webdav-stub';
import { installRoutes, WebMockBackend, type MockHolder } from './web';
import { getExtensionId, closeExtraPages, openExtensionPage } from '../helpers/service-worker';
import { makeBaselineStorage } from './constants';
import { makeConnectionSeed, type ConnectionSeed, type OpenSeeded } from '../helpers/connection-seed';
import { sel } from '../helpers/selectors';
import { getMinistackS3 } from '../helpers/s3';
import type { S3Client } from '@aws-sdk/client-s3';
import { openExplorerView } from '../helpers/explorer';

// The copy prepared by setup/extension.setup.ts: e2e environment, host
// permissions granted at install time.
const EXT_PATH = path.resolve(__dirname, '../../dist/extension-e2e');

// Worker-scoped launch options. `hostResolverRules` are MAP fragments composed
// into the single --host-resolver-rules flag Chromium honors (a second flag
// would be ignored). The fixture always prepends a GA null-route so an
// un-intercepted GA request fails DNS instead of reaching the live property.
export type ExtensionLaunchOptions = {
    extraLaunchArgs?: string[];
    hostResolverRules?: string[];
};

/**
 * Launch a persistent context with an unpacked extension loaded.
 *
 * The null-routes are the hermeticity backstop and belong to every context that
 * loads the extension, not just the fixture's — a second launcher with its own list
 * has already drifted twice. Add new ones here.
 */
export async function launchExtensionContext(
    extPath: string,
    opts: ExtensionLaunchOptions = {},
): Promise<BrowserContext> {
    const hostRules = [
        'MAP www.google-analytics.com ~NOTFOUND',
        'MAP app.streamvessel.com ~NOTFOUND',
        'MAP github.com ~NOTFOUND',
        'MAP api.github.com ~NOTFOUND',
        'MAP dav.e2e.test ~NOTFOUND',
        'MAP *.githubusercontent.com ~NOTFOUND',
        ...(opts.hostResolverRules ?? []),
    ];
    return chromium.launchPersistentContext('', {
        // MV3 extensions don't run in Playwright's classic headless mode. Chrome's
        // "new" headless (>=109) does support extensions; pass it via args while
        // keeping `headless: false` so Playwright doesn't add the legacy `--headless`
        // flag. CI on Linux still works fine; on Windows this avoids popping up a
        // visible Chrome window per test run.
        headless: false,
        args: [
            '--headless=new',
            `--disable-extensions-except=${extPath}`,
            `--load-extension=${extPath}`,
            '--no-sandbox',
            `--host-resolver-rules=${hostRules.join(', ')}`,
            ...(opts.extraLaunchArgs ?? []),
        ],
        // Set by the smoke test: one video per page.
        ...(process.env['E2E_VIDEO_DIR']
            ? { recordVideo: { dir: process.env['E2E_VIDEO_DIR'], size: { width: 1280, height: 800 } } }
            : {}),
    });
}

type WorkerFixtures = {
    workerContext: BrowserContext;
    extensionId: string;
    mockHolder: MockHolder;
    s3: S3Client;
    githubStubHolder: GitHubStub;
    webdavStubHolder: WebDavStub;
};

type TestFixtures = {
    context: BrowserContext;
    extensionPage: Page;
    mockBackend: WebMockBackend;
    openSeeded: OpenSeeded;
    openSeededExplorerView: OpenSeeded;
    github: GitHubStub;
    webdav: WebDavStub;
};

export const test = base.extend<TestFixtures, WorkerFixtures & ExtensionLaunchOptions>({
    extraLaunchArgs: [[], { option: true, scope: 'worker' }],
    hostResolverRules: [[], { option: true, scope: 'worker' }],

    // Same reason as mockHolder: workerContext installs over it.
    githubStubHolder: [async ({}, use) => {
        await use({ state: defaultGitHubStubState(), requests: [], polls: 0 });
    }, { scope: 'worker' }],

    // Same reason as githubStubHolder: workerContext installs over it.
    webdavStubHolder: [async ({}, use) => {
        await use({ state: defaultWebDavStubState(), requests: [] });
    }, { scope: 'worker' }],

    // Takes no dependencies on purpose: workerContext depends on this, and a fixture
    // that needed the context in order to install would close that loop.
    mockHolder: [async ({}, use) => {
        await use({ mock: new WebMockBackend() });
    }, { scope: 'worker' }],

    // Stateless and identically configured at every call site; one per worker.
    s3: [async ({}, use) => {
        await use(getMinistackS3());
    }, { scope: 'worker' }],

    // Worker-scoped: launched once per Playwright worker (which equals the
    // whole run while `workers: 1`). Closed at worker shutdown.
    workerContext: [async ({ mockHolder, githubStubHolder, webdavStubHolder,
                            extraLaunchArgs, hostResolverRules }, use) => {
        const ctx = await launchExtensionContext(EXT_PATH, { extraLaunchArgs, hostResolverRules });

        // Once per context, not per test: the context outlives a test and handlers would stack.
        await installRoutes(ctx, mockHolder);

        // 204 every GA4 hit so the live property is never reached. Asserting on the
        // events is the ga4 suite's business (e2e/cloud/), not this fixture's.
        await blockGa4(ctx);

        // Interception rather than a DNS map: GitHub is https-only and fulfilling a
        // route needs no certificate for it. Its hosts are null-routed above, so a
        // route that stops matching fails rather than reaching the real GitHub.
        await installGitHubStub(ctx, githubStubHolder);

        // Same approach for WebDAV: interception, with the host null-routed above so a
        // route that stops matching fails rather than reaching the internet.
        await installWebDavStub(ctx, webdavStubHolder);

        // background.js opens a welcome tab on first install. Close it once
        // here; subsequent tests won't trigger it again because the same
        // context persists across the worker's lifetime.
        const welcomePage = await ctx.waitForEvent('page', {
            timeout: 2000,
            predicate: p => p.url().includes('#/welcome'),
        }).catch(() => null);
        // page.close().catch(() => {}) here and below: when the persistent
        // context is mid-teardown, page.close() can reject. Swallow safely —
        // the page is going away anyway.
        if (welcomePage) await welcomePage.close().catch(() => {});

        await use(ctx);
        await ctx.close();
        // While recording, closing the context first writes out every video.
    }, { scope: 'worker', timeout: process.env['E2E_VIDEO_DIR'] ? 180_000 : undefined }],

    extensionId: [async ({ workerContext }, use) => {
        const id = await getExtensionId(workerContext);
        await use(id);
    }, { scope: 'worker' }],

    // Test-scoped passthrough so spec call sites keep using `context`. The
    // returned BrowserContext is the same persistent context across the whole
    // worker — per-test isolation is enforced by `extensionPage`'s reset and
    // by each spec's own beforeEach when it bypasses `extensionPage`.
    context: async ({ workerContext }, use) => {
        await use(workerContext);
    },

    // Test-scoped surface: the stub is installed once, its answers are per test. auto,
    // like mockBackend: a spec that never names it would otherwise inherit whatever the
    // last one left behind.
    github: [async ({ githubStubHolder }, use) => {
        githubStubHolder.state = defaultGitHubStubState();
        githubStubHolder.requests.length = 0;
        githubStubHolder.polls = 0;
        await use(githubStubHolder);
    }, { auto: true }],

    // Same reason: a spec that never names it would inherit the last one's state.
    webdav: [async ({ webdavStubHolder }, use) => {
        webdavStubHolder.state = defaultWebDavStubState();
        webdavStubHolder.requests.length = 0;
        await use(webdavStubHolder);
    }, { auto: true }],

    // auto: every test gets a fresh backend, including the specs that never name it.
    mockBackend: [async ({ mockHolder }, use) => {
        mockHolder.mock = new WebMockBackend();
        await use(mockHolder.mock);
    }, { auto: true }],

    extensionPage: async ({ context, extensionId }, use) => {
        await resetExtensionState(context);
        const page = await openExtensionPage(context, extensionId);
        await use(page);
        await page.close().catch(() => {});
    },

    // A function, not a pre-opened page: specs seed their bucket and set the viewport
    // before opening. See e2e/README.md.
    openSeeded: async ({ context, extensionPage, extensionId }, use) => {
        await use(async (overrides = {}) => {
            const seed = await openSeededConnection(context, extensionPage, extensionId, overrides);
            await pwExpect(extensionPage.locator(sel.explorerTree)).toBeVisible({ timeout: 15_000 });
            return seed;
        });
    },

    // openSeeded on the two-pane view, seeded so the shell mounts on it. The toggle is the
    // fallback for a shell that read storage before the write landed.
    openSeededExplorerView: async ({ context, extensionPage, extensionId }, use) => {
        await use(async (overrides = {}) => {
            const seed = await openSeededConnection(context, extensionPage, extensionId, overrides,
                { explorer_view: 'explorer' });
            const fileList = extensionPage.locator(sel.feFileList);
            await pwExpect(extensionPage.locator(`${sel.feFileList}, ${sel.explorerTree}`).first())
                .toBeVisible({ timeout: 15_000 });
            if (!await fileList.isVisible()) {
                await openExplorerView(extensionPage);
            }
            return seed;
        });
    },
});

export const expect = test.expect;

async function openSeededConnection(context: BrowserContext, page: Page, extensionId: string,
                                    overrides: Parameters<OpenSeeded>[0], storage: Record<string, unknown> = {},
): Promise<ConnectionSeed> {
    const seed = makeConnectionSeed(overrides);
    // Merge, not reset: extensionPage already wrote the baseline.
    await setExtensionStorage(context, { ...storage, [seed.storageKey]: seed.record });
    // Hash nav: bucket-selector reads storage on route activation, after the write above.
    // ?open= is the form the connections list navigates with.
    await page.goto(`chrome-extension://${extensionId}/index.html#/s3-explorer?open=${seed.id}`);
    return seed;
}

/**
 * The per-test reset `extensionPage` runs before opening its page: chrome.storage back to
 * the baseline, stale tabs closed. A spec that bypasses `extensionPage` calls it in its
 * own beforeEach.
 */
export async function resetExtensionState(context: BrowserContext): Promise<void> {
    await resetExtensionStorage(context, makeBaselineStorage());
    // Persistent contexts require >=1 page; close everything except a single placeholder.
    await closeExtraPages(context);
}

export type ExtensionTestOptions = ExtensionLaunchOptions;
