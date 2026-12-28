import { defineConfig } from '@playwright/test';
import { baseConfig } from './playwright.base';

// Requires build:electron-renderer + build:electron-main; xvfb on Linux (no headless Electron);
// and both containers (`pnpm exec tsx e2e/compose.ts up -d --wait ministack webdav`).
export default defineConfig({
    ...baseConfig('playwright-report-electron'),
    // electron-webdav.spec.ts writes to the one WebDAV share the container serves, and
    // electron-s3.spec.ts to the one MiniStack bucket, so two workers would race them; the
    // guard turns a --workers flag into a failure that says so.
    globalSetup: require.resolve('./global-setup'),
    testDir: './specs',
    // Anchored on a path separator: unanchored, a checkout under a directory
    // like .worktrees/electron-foo/ would match EVERY spec.
    testMatch: /[\\/]electron-.*\.spec\.ts$/,
    projects: [{ name: 'electron-app' }],
});
