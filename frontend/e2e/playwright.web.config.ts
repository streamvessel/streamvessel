import { defineConfig } from '@playwright/test';
import { baseConfig } from './playwright.base';
import { CHECKOUT_ROOT, WEB_SERVER_PORT } from './env';

// CI sets E2E_WEB_DIST to the bundle build-prod made, so the runner compiles nothing.
// Locally `ng serve`, which needs no build.
const dist = process.env['E2E_WEB_DIST'];

export default defineConfig({
    // undefined restores Playwright's CPU-derived default. None of the extension
    // config's reasons for workers:1 apply here: no persistent context, no MiniStack
    // bucket, no chrome.storage, and mockBackend installs its routes per page.
    ...baseConfig('playwright-report-web', { workers: undefined, fullyParallel: true }),
    testDir: './specs/web',
    // CI sets it on a PR that touches nothing the log viewer depends on: this spec starts DuckDB.
    testIgnore: process.env['E2E_SKIP_LOG_VIEWER'] ? [/[\\/]log-viewer-phone\.spec\.ts$/] : [],
    webServer: {
        // package.json's `start` script plus a port. Not `pnpm start -- --port N`:
        // on Windows pnpm forwards a literal `--` to the command.
        command: dist
            ? `pnpm exec tsx e2e/serve-dist.ts ${dist} ${WEB_SERVER_PORT}`
            : `pnpm exec ng serve --host 127.0.0.1 --port ${WEB_SERVER_PORT}`,
        cwd: CHECKOUT_ROOT,
        url: `http://localhost:${WEB_SERVER_PORT}`,
        timeout: 180_000,
        reuseExistingServer: !process.env['CI'],
        stdout: 'ignore',
        stderr: 'pipe',
    },
    projects: [
        {
            name: 'chromium-web',
            // Stock Playwright `test`: no extension fixture, so neither Docker nor a build.
            use: { baseURL: `http://localhost:${WEB_SERVER_PORT}` },
        },
        {
            // The specs of src/app/ee/, which need its code in the build served. A checkout without
            // the Enterprise code has neither folder, and this project then has no spec.
            name: 'chromium-web-ee',
            testDir: './ee/specs',
            use: { baseURL: `http://localhost:${WEB_SERVER_PORT}` },
        },
    ],
});
