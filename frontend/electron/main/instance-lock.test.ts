import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startedByAppImageUpdate, waitForInstanceLock } from './instance-lock';

const noWait = () => Promise.resolve();

describe('startedByAppImageUpdate', () => {
    it('is the launch electron-updater marks', () => {
        assert.strictEqual(startedByAppImageUpdate({ APPIMAGE_SILENT_INSTALL: 'true' }), true);
    });

    it('is not the run of an update installed on quit, which the old app waits for', () => {
        assert.strictEqual(startedByAppImageUpdate({ APPIMAGE_SILENT_INSTALL: 'true', APPIMAGE_EXIT_AFTER_INSTALL: 'true' }), false);
    });

    it('is not a launch by hand', () => {
        assert.strictEqual(startedByAppImageUpdate({ APPIMAGE: '/apps/a.AppImage' }), false);
    });
});

describe('waitForInstanceLock', () => {
    it('takes the lock once the old app lets go of it', async () => {
        let asked = 0;
        assert.strictEqual(await waitForInstanceLock(() => ++asked === 3, 1_000, 200, noWait), true);
        assert.strictEqual(asked, 3);
    });

    it('gives up after the timeout', async () => {
        let asked = 0;
        assert.strictEqual(await waitForInstanceLock(() => { asked++; return false; }, 1_000, 200, noWait), false);
        assert.strictEqual(asked, 5);
    });
});
