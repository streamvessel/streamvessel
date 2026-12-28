import { defineConfig } from '@playwright/test';
import { baseConfig } from './playwright.base';

// On a throwaway machine (installer/global-setup.ts): the Windows installer, or the Linux AppImage.
// The SV_SMOKE_* variables it needs come from .github/actions/desktop-installer-smoke on Windows and
// the frontend-build-linux job in ci.yml.
export default defineConfig({
    ...baseConfig('playwright-report-installer'),
    globalSetup: require.resolve('./installer/global-setup'),
    testDir: './installer',
    testMatch: process.platform === 'win32' ? 'install-update.spec.ts' : 'appimage-update.spec.ts',
    // One machine-wide install, one serial story: a retry would start from a half-run state.
    retries: 0,
    projects: [{ name: 'installer' }],
});
