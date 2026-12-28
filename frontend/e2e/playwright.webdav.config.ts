import { defineConfig } from '@playwright/test';
import path from 'node:path';
import type { ExtensionTestOptions } from './fixtures/extension';
import { baseConfig } from './playwright.base';

/**
 * The WebDAV suite, on its own because its server is its own.
 *
 * It runs in EXTENSION mode like the main suite — the connector is extension-only, and
 * the web mock serves `/be/api/...` and knows nothing about a WebDAV server — but against
 * a real Apache `mod_dav` from docker-compose rather than MiniStack. Splitting it out
 * rather than adding a project to playwright.config.ts keeps the extension suite's Docker
 * dependency to one service, lets this one be run alone while working on the connector,
 * and gives CI a job whose failures name WebDAV.
 *
 * Two kinds of spec live here and both belong:
 *
 *   - against the real server, for anything where RFC 4918 decides the answer. The write
 *     verbs are all of this: MKCOL's 409, DELETE's recursion, COPY/MOVE's Destination and
 *     Overwrite, the 403 on a self-copy. A hand-written fake agrees with whoever wrote it.
 *   - against the route-interception stub, for what a real server cannot be asked to do on
 *     demand: a member it refuses to stat, an href that escapes the base, a blocked
 *     status.php, an SSO redirect on a download.
 *
 * `workers: 1` is inherited and load-bearing twice over: one persistent browser context,
 * and one share that every spec file writes to — hence the same globalSetup guard the
 * extension config uses, which turns a `--workers` flag into a failure that names itself.
 */
export default defineConfig<ExtensionTestOptions>({
    ...baseConfig('playwright-report-webdav'),
    globalSetup: require.resolve('./global-setup'),
    testDir: './specs/webdav',
    projects: [
        {
            name: 'webdav-setup',
            testDir: path.resolve(__dirname, 'setup'),
            testMatch: /webdav\.setup\.ts$/,
        },
        {
            name: 'chromium-webdav',
            dependencies: ['webdav-setup'],
        },
    ],
});
