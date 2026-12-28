import { test as setup } from '@playwright/test';
import path from 'node:path';
import { patchEnvironmentInDir } from './patch-environment';
import { prepareExtensionDirs } from './prepare-extension-dirs';
import { environment as e2eEnvironment } from '../../src/environments/environment.extension-e2e';
import { provisionMinistack } from '../helpers/ministack-provision';

// The published build (`pnpm run build-extension`), left untouched.
const BUILT_EXT = path.resolve(__dirname, '../../dist/extension');
const E2E_EXT = path.resolve(__dirname, '../../dist/extension-e2e');
const E2E_EXT_UNGRANTED = path.resolve(__dirname, '../../dist/extension-e2e-ungranted');

// Staged under a name nothing loads: until the patch rewrites it, this copy still
// carries the published build's production credentials.
const STAGED_EXT = `${E2E_EXT}-staging`;

// The fixture loads E2E_EXT (see fixtures/extension.ts); permission-prompt.spec.ts
// loads E2E_EXT_UNGRANTED so the runtime gate fires.
setup('prepare e2e extension dirs', async () => {
    prepareExtensionDirs(
        { built: BUILT_EXT, granted: E2E_EXT, ungranted: E2E_EXT_UNGRANTED, staging: STAGED_EXT },
        dir => patchEnvironmentInDir(dir, e2eEnvironment),
    );
});

setup('provision MiniStack bucket + assume-role', async () => {
    await provisionMinistack();
});
