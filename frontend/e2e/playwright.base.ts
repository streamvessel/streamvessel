import type { PlaywrightTestConfig, Project as PlaywrightProject } from '@playwright/test';
import path from 'node:path';

export function baseConfig(
    reportDirName: string,
    overrides: Pick<PlaywrightTestConfig, 'workers' | 'fullyParallel'> = {},
): PlaywrightTestConfig {
    return {
        // Inert while workers is 1; kept so the web config's override reads as a
        // deliberate pair rather than a stray setting.
        fullyParallel: false,
        // Load-bearing for the EXTENSION config only: one worker-scoped persistent
        // context, one MiniStack bucket, one chrome.storage. The web config overrides
        // both — it has none of those, and its mock installs routes per page.
        workers: 1,
        ...overrides,
        forbidOnly: !!process.env['CI'],
        retries: process.env['CI'] ? 1 : 0,
        // A test that fails and passes on its retry fails CI. The retry stays, so the report still
        // tells a flake (red, then green) from a break (red twice); it no longer hides one.
        failOnFlakyTests: !!process.env['CI'],
        reporter: [
            ['list'],
            // Resolved against this file so the report lands under e2e/ regardless of cwd.
            ['html', { outputFolder: path.resolve(__dirname, reportDirName), open: 'never' }],
        ],
        timeout: 30_000,
        expect: { timeout: 5_000 },
        use: {
            actionTimeout: 5_000,
            trace: 'retain-on-failure',
            // Screenshots reach every project: ArtifactsRecorder iterates
            // _allContexts(), which includes the hand-launched persistent context.
            screenshot: 'only-on-failure',
            // Only chromium-web. `video` is consumed by the built-in `context`
            // fixture, which fixtures/extension.ts overrides and _electron.launch
            // bypasses, so no extension or electron run has ever produced one.
            video: 'retain-on-failure',
        },
    };
}

/**
 * Patches the two dist/extension-e2e* copies and provisions the MiniStack bucket and assume-role.
 * Every config that runs the extension build depends on it by its name.
 *
 * It matches this ONE file, not every *.setup.ts in the directory: the WebDAV config has a setup
 * of its own there, and a glob swept it into this project, so the extension job, which starts no
 * WebDAV container, spent its startup budget waiting for one and failed a setup step that has
 * nothing to do with it. A further config's setup must name itself, or stay out of this pattern.
 */
export const extensionSetupProject: PlaywrightProject = {
    name: 'extension-setup',
    // Setup files live outside each config's testDir.
    testDir: path.resolve(__dirname, 'setup'),
    testMatch: /[\\/]extension\.setup\.ts$/,
};
