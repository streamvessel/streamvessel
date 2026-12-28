import { defineConfig } from '@playwright/test';
import type { ExtensionTestOptions } from './fixtures/extension';

import { baseConfig, extensionSetupProject } from './playwright.base';

/**
 * Upload throughput (e2e/bench/, `pnpm run e2e:bench`). Not in CI's suite: it times uploads of
 * hundreds of files and its numbers mean something only on a quiet machine. Same build, setup
 * and fixture as the extension config.
 */
export default defineConfig<ExtensionTestOptions>({
    ...baseConfig('playwright-report-bench'),
    timeout: 900_000,
    globalSetup: require.resolve('./global-setup'),
    testDir: './bench',
    projects: [
        extensionSetupProject,
        {
            name: 'upload-bench',
            testMatch: /upload-throughput\.bench\.ts$/,
            dependencies: ['extension-setup'],
        },
    ],
});
