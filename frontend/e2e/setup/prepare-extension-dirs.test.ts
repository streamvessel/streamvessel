import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareExtensionDirs, E2eExtensionDirs } from './prepare-extension-dirs';
import { patchEnvironmentInDir } from './patch-environment';
import { environment as e2eEnvironment } from '../../src/environments/environment.extension-e2e';

// Shaped like the real emit: patch-environment.ts anchors on these two fields.
const BUNDLE = 'const v={production:!0,target:"extension",ga4:{measurementId:"G-REAL",apiSecret:"real"}};';
const PAYLOAD = { production: true, target: 'extension', ga4: { measurementId: 'G-E2ETESTONLY' } };

describe('prepareExtensionDirs', () => {
    let root: string;
    let dirs: E2eExtensionDirs;

    function patch(dir: string): void {
        patchEnvironmentInDir(dir, PAYLOAD);
    }

    function writeBuilt(bundle: string): void {
        mkdirSync(path.join(dirs.built, 'assets'), { recursive: true });
        writeFileSync(path.join(dirs.built, 'main.js'), bundle);
        writeFileSync(path.join(dirs.built, 'assets', 'icon.png'), 'not-really-a-png');
        writeFileSync(path.join(dirs.built, 'manifest.json'), JSON.stringify({
            host_permissions: ['https://granted.example/*'],
            optional_host_permissions: ['https://optional.example/*'],
        }, null, 4) + '\n');
    }

    const manifestIn = (dir: string) => JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const bundleIn = (dir: string) => readFileSync(path.join(dir, 'main.js'), 'utf8');

    beforeEach(() => {
        // Never under dist/: those paths belong to a real e2e run that may be in flight.
        root = mkdtempSync(path.join(os.tmpdir(), 'prepare-extension-dirs-'));
        dirs = {
            built: path.join(root, 'extension'),
            granted: path.join(root, 'extension-e2e'),
            ungranted: path.join(root, 'extension-e2e-ungranted'),
            staging: path.join(root, 'extension-e2e-staging'),
        };
        writeBuilt(BUNDLE);
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    });

    it('patches both loadable copies', () => {
        prepareExtensionDirs(dirs, patch);

        for (const dir of [dirs.granted, dirs.ungranted]) {
            assert.match(bundleIn(dir), /G-E2ETESTONLY/, dir);
            assert.doesNotMatch(bundleIn(dir), /G-REAL/, dir);
            assert.ok(existsSync(path.join(dir, 'assets', 'icon.png')), dir);
        }
    });

    // The suite's artifact must carry no Drive client id: with the GOOGLE_DRIVE flag on, as
    // shipped, that missing id is all that keeps Send to Drive and Import from Google Drive
    // out of the menus (driveEnabled), and no live OAuth client belongs in a test build.
    it('leaves no Drive client id in either copy once the real e2e payload is patched in', () => {
        writeBuilt('const v={production:!0,target:"extension",'
            + 'google:{driveClientId:"1083-real.apps.googleusercontent.com"},'
            + 'ga4:{measurementId:"G-REAL",apiSecret:"real"}};');

        prepareExtensionDirs(dirs, dir => patchEnvironmentInDir(dir, e2eEnvironment));

        for (const dir of [dirs.granted, dirs.ungranted]) {
            // The id, not the field name: an empty placeholder would keep Drive hidden too.
            assert.doesNotMatch(bundleIn(dir), /googleusercontent\.com/, dir);
            assert.doesNotMatch(bundleIn(dir), /G-REAL/, dir);
        }
    });

    it('folds the optional host permissions into the granted copy only', () => {
        prepareExtensionDirs(dirs, patch);

        const granted = manifestIn(dirs.granted);
        assert.equal(granted.optional_host_permissions, undefined);
        assert.deepEqual(granted.host_permissions, [
            'https://granted.example/*',
            'https://optional.example/*',
        ]);

        const ungranted = manifestIn(dirs.ungranted);
        assert.deepEqual(ungranted.optional_host_permissions, ['https://optional.example/*']);
        assert.deepEqual(ungranted.host_permissions, ['https://granted.example/*']);
    });

    // The nesting asserts the patch ran exactly once, so this cannot pass by never
    // calling it at all.
    it('patches before either loadable directory exists', () => {
        const loadableWhenPatched: string[][] = [];

        prepareExtensionDirs(dirs, dir => {
            loadableWhenPatched.push([dirs.granted, dirs.ungranted].filter(existsSync));
            patch(dir);
        });

        assert.deepEqual(loadableWhenPatched, [[]]);
    });

    it('removes the staging copy on success', () => {
        prepareExtensionDirs(dirs, patch);

        assert.equal(existsSync(dirs.staging), false);
    });

    it('leaves no loadable directory when the patch throws', () => {
        writeBuilt('const v={notAnEnvironmentObject:1};');

        assert.throws(
            () => prepareExtensionDirs(dirs, patch),
            /exactly one environment object/,
        );
        assert.equal(existsSync(dirs.granted), false);
        assert.equal(existsSync(dirs.ungranted), false);
        assert.equal(existsSync(dirs.staging), false);
        assert.ok(existsSync(dirs.built), 'the published build must survive a failed run');
    });

    // A broken manifest throws at the fold, which is after the ungranted copy is
    // written — the only case where cleanup has a loadable directory to remove.
    it('removes a loadable copy already written when a later step throws', () => {
        writeFileSync(path.join(dirs.built, 'manifest.json'), '{ not json');

        assert.throws(() => prepareExtensionDirs(dirs, patch));

        assert.equal(existsSync(dirs.ungranted), false);
        assert.equal(existsSync(dirs.granted), false);
        assert.equal(existsSync(dirs.staging), false);
    });

    it('never modifies the published build', () => {
        prepareExtensionDirs(dirs, patch);

        assert.match(bundleIn(dirs.built), /G-REAL/);
        assert.deepEqual(manifestIn(dirs.built).optional_host_permissions, ['https://optional.example/*']);
    });

    it('removes stale files a previous run left in a loadable copy', () => {
        prepareExtensionDirs(dirs, patch);
        writeFileSync(path.join(dirs.granted, 'stale-chunk.js'), 'x');

        prepareExtensionDirs(dirs, patch);

        assert.equal(existsSync(path.join(dirs.granted, 'stale-chunk.js')), false);
    });
});
