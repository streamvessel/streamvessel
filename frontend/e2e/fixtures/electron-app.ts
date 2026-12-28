import { test as base, _electron as electron, ElectronApplication, Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHECKOUT_ROOT } from '../env';

// Per-run store, OUTSIDE the real userData directory. An unpackaged launch
// otherwise resolves app.getPath('userData') to %APPDATA%\stream-vessel — the
// very store `pnpm exec electron .` and the manual-desktop-launch skill write
// to — so an e2e run would destroy the developer's manual-QA connections.
// Chromium's --user-data-dir switch relocates it, and app.getPath('userData')
// resolves underneath, so the specs still exercise the real SafeKv → disk →
// cold-boot path.
export const USER_DATA_DIR = path.join(os.tmpdir(), `sv-desktop-e2e-${process.pid}`);

// A run's first launch is cold (Electron's binary and the bundle off disk) and took over 30 s on
// CI once, which failed whichever spec came first while it was still setting up its app.
const LAUNCH_TIMEOUT_MS = 60_000;

// Both the fixture and the restart-half of the persistence spec launch through
// this, so they always share one store.
export function launchApp(hostResolverRules: string[] = [], env: Record<string, string> = {}): Promise<ElectronApplication> {
    // Chromium honours one --host-resolver-rules switch, so a spec's maps are joined into it.
    const rules = hostResolverRules.length ? [`--host-resolver-rules=${hostResolverRules.join(', ')}`] : [];
    return electron.launch({
        args: ['.', `--user-data-dir=${USER_DATA_DIR}`, ...rules],
        // Playwright starts Electron with exactly this environment, so it carries the runner's own.
        ...(Object.keys(env).length ? { env: { ...process.env, ...env } as Record<string, string> } : {}),
        // Electron resolves the "main" field from the root package.json, as `pnpm exec electron .` does.
        cwd: CHECKOUT_ROOT,
        timeout: LAUNCH_TIMEOUT_MS,
    });
}

// `force` only swallows ENOENT. Chromium keeps LOCK / *.ldb handles open for a moment after
// exit, so a bare rmSync right after app.close() can throw EBUSY/EPERM on Windows; retry
// through it.
export function resetUserData(): void {
    fs.rmSync(USER_DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

export async function firstWindow(app: ElectronApplication): Promise<Page> {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    return page;
}

/**
 * `hostResolverRules`: a spec's DNS maps. `appEnv`: variables added to the app's environment, such
 * as `SV_DISK_FOR_TESTS` (electron/main/disk/disk-switch.ts), which an unpackaged app alone reads.
 */
export type ElectronTestOptions = { hostResolverRules: string[]; appEnv: Record<string, string> };

export const test = base.extend<{ electronApp: ElectronApplication; appPage: Page } & ElectronTestOptions>({
    hostResolverRules: [[], { option: true }],
    appEnv: [{}, { option: true }],

    // A budget of their own, beside the test's: start-up is not what a spec measures.
    electronApp: [async ({ hostResolverRules, appEnv }, use) => {
        const app = await launchApp(hostResolverRules, appEnv);
        await use(app);
        await app.close();
    }, { timeout: LAUNCH_TIMEOUT_MS }],
    appPage: [async ({ electronApp }, use) => {
        await use(await firstWindow(electronApp));
    }, { timeout: LAUNCH_TIMEOUT_MS }],
});

export const expect = test.expect;
