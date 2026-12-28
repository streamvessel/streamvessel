import { defineConfig } from '@playwright/test';
import type { ExtensionTestOptions } from './fixtures/extension';

import { baseConfig, extensionSetupProject } from './playwright.base';

/**
 * The transfer UX smoke test (e2e/smoke/, `pnpm run e2e:smoke`). Not in CI's suite: it slows
 * every write and waits through quiet periods, so it takes minutes. Same build, setup and
 * fixture as the extension config.
 */
export default defineConfig<ExtensionTestOptions>({
    ...baseConfig('playwright-report-smoke'),
    // Writes are slowed and each scenario waits for the screen to settle.
    timeout: 180_000,
    globalSetup: require.resolve('./global-setup'),
    testDir: './smoke',
    projects: [
        extensionSetupProject,
        {
            name: 'transfer-ux-smoke',
            testMatch: /transfer-ux\.spec\.ts$/,
            // Not --grep: the runner passes arguments through a shell, which splits "E1 |D7 ".
            ...(process.env['SMOKE_GREP'] ? { grep: new RegExp(process.env['SMOKE_GREP']) } : {}),
            dependencies: ['extension-setup'],
        },
    ],
});
