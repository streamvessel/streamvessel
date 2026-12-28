import { test as setup } from '@playwright/test';
import path from 'node:path';
import { patchEnvironmentInDir } from './patch-environment';
import { prepareExtensionDirs } from './prepare-extension-dirs';
import { environment as e2eEnvironment } from '../../src/environments/environment.extension-e2e';
import { clearWebDavShare, waitForWebDav } from '../helpers/webdav-server';

// The same three directories the extension suite prepares, and for the same reason:
// the published build carries production GA4 credentials until it is patched.
const BUILT_EXT = path.resolve(__dirname, '../../dist/extension');
const E2E_EXT = path.resolve(__dirname, '../../dist/extension-e2e');
const E2E_EXT_UNGRANTED = path.resolve(__dirname, '../../dist/extension-e2e-ungranted');
const STAGED_EXT = `${E2E_EXT}-staging`;

// Duplicated from extension.setup.ts rather than shared, deliberately: the two configs
// run independently and neither may depend on the other's setup project having run. The
// step is idempotent, so doing it twice across two suites costs a copy and nothing else.
setup('prepare e2e extension dirs', async () => {
    prepareExtensionDirs(
        { built: BUILT_EXT, granted: E2E_EXT, ungranted: E2E_EXT_UNGRANTED, staging: STAGED_EXT },
        dir => patchEnvironmentInDir(dir, e2eEnvironment),
    );
});

// Not seeding, just emptying: each spec file seeds what it needs, because these tests
// write and one file's leftovers would decide the next file's result. This is the reset
// for whatever a killed run left behind.
setup('empty the WebDAV share', async () => {
    // Longer than the 30s config default: this is the step that absorbs container startup.
    setup.setTimeout(90_000);
    // Compose has no healthcheck for this service, so `up --wait` returns as soon as the
    // container is running — Apache may still be binding. Wait here, where a timeout names
    // the container, rather than letting the first PROPFIND fail as a connection refused.
    await waitForWebDav();
    await clearWebDavShare();
});
