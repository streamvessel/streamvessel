import { defineConfig } from '@playwright/test';
import path from 'node:path';
import type { ExtensionTestOptions } from './fixtures/extension';

import { MINISTACK_PORT, VHOST_STUB_PORT } from './env';
import { baseConfig, extensionSetupProject } from './playwright.base';

export default defineConfig<ExtensionTestOptions>({
    ...baseConfig('playwright-report-extension'),
    // Turns workers:1 from a default a CLI flag can override into a hard failure.
    globalSetup: require.resolve('./global-setup'),
    testDir: './specs',
    projects: [
        extensionSetupProject,
        {
            name: 'chromium-extension',
            // headed-via-xvfb is required for MV3 extensions; the fixture sets headless: false
            // Specs needing their own --host-resolver-rules run in dedicated projects below and
            // are excluded here — without the DNS map they would hit the real internet. The
            // web and electron-* specs are excluded via testIgnore because they have their own
            // configs now (playwright.web.config.ts, playwright.electron.config.ts).
            testMatch: /^(?!.*(assume-role-aws-flow|endpoint-bucket-detection)).*\.spec\.ts$/,
            // specs/webdav has its own config and its own server (playwright.webdav.config.ts);
            // without this it would run here too, with no WebDAV container up.
            testIgnore: [/[\\/]specs[\\/]web[\\/]/, /[\\/]specs[\\/]electron-/,
                         /[\\/]specs[\\/]webdav[\\/]/,
                         // CI sets it on a PR that touches nothing the log viewer depends on.
                         ...(process.env['E2E_SKIP_LOG_VIEWER'] ? [/[\\/]log-viewer\.spec\.ts$/] : [])],
            dependencies: ['extension-setup'],
        },
        {
            // The specs of src/app/cloud/: the GA4 assertions and the engagement prompts.
            // The hosted build replaces this directory together with src/app/cloud/. Same build,
            // same fixture underneath; e2e/cloud/ga4/fixture.ts adds the GA4 event capture.
            name: 'chromium-extension-cloud',
            testDir: path.resolve(__dirname, 'cloud'),
            dependencies: ['extension-setup'],
        },
        {
            name: 'chromium-extension-aws-rewrite',
            testMatch: /assume-role-aws-flow\.spec\.ts$/,
            dependencies: ['extension-setup'],
            use: {
                // Composed into the single --host-resolver-rules flag by the
                // fixture (alongside the GA null-route) so *.amazonaws.com routes
                // to MiniStack at the network layer.
                hostResolverRules: [
                    `MAP s3.amazonaws.com 127.0.0.1:${MINISTACK_PORT}`,
                    `MAP sts.amazonaws.com 127.0.0.1:${MINISTACK_PORT}`,
                ],
                // MiniStack serves HTTP only; we use http:// in the test
                // endpoint, but the SDK may attempt HTTPS upgrades. Ignore TLS
                // errors as belt-and-suspenders.
                extraLaunchArgs: ['--ignore-certificate-errors'],
            },
        },
        {
            name: 'chromium-extension-bucket-vhost',
            testMatch: /endpoint-bucket-detection\.spec\.ts$/,
            dependencies: ['extension-setup'],
            use: {
                // Routes the DO Spaces host to the in-spec stub (helpers/bucket-vhost-stub.ts),
                // which answers like a real bucket virtual-host: 200 + x-amz-bucket-region + a
                // body the SDK reads as an empty bucket list. MiniStack cannot stand in — it
                // does not emit that header, and a 127.0.0.1 endpoint infers as provider
                // `other`, which correctly disables detection.
                //
                // Composed into the single --host-resolver-rules flag by the fixture; Chromium
                // ignores a second one.
                hostResolverRules: [
                    `MAP *.digitaloceanspaces.com 127.0.0.1:${VHOST_STUB_PORT}`,
                ],
            },
        },
    ],
});
