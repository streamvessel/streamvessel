import { defineConfig } from '@playwright/test';
import { baseConfig } from './playwright.base';
import { CHECKOUT_ROOT, WEB_SERVER_PORT } from './env';

/**
 * Copy throughput between two account connections (e2e/bench/copy-throughput.bench.ts,
 * `pnpm run e2e:bench:copy`). The web build against `ng serve`, as the web config runs it, with
 * the buckets and relay-links faked in the spec. Not in CI's suite: its numbers mean something
 * only on a quiet machine, so it runs one test at a time.
 */
export default defineConfig({
    ...baseConfig('playwright-report-copy-bench', { workers: 1 }),
    timeout: 900_000,
    testDir: './bench',
    webServer: {
        command: `pnpm exec ng serve --host 127.0.0.1 --port ${WEB_SERVER_PORT}`,
        cwd: CHECKOUT_ROOT,
        url: `http://localhost:${WEB_SERVER_PORT}`,
        timeout: 180_000,
        reuseExistingServer: true,
        stdout: 'ignore',
        stderr: 'pipe',
    },
    projects: [
        {
            name: 'copy-bench',
            testMatch: /copy-throughput\.bench\.ts$/,
            use: { baseURL: `http://localhost:${WEB_SERVER_PORT}` },
        },
    ],
});
