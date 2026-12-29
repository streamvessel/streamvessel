import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mainWindowPreferences } from './web-preferences';

describe('mainWindowPreferences', () => {
    const prefs = mainWindowPreferences('/app/preload.js', { version: '1.2.3', storageEncrypted: false, diskServed: true, trashName: 'the Trash' });

    it('never loads what is dropped on the window', () => {
        assert.strictEqual(prefs.navigateOnDragDrop, false);
    });

    it('keeps the page away from Node and from the preload\'s world', () => {
        assert.strictEqual(prefs.nodeIntegration, false);
        assert.strictEqual(prefs.contextIsolation, true);
        assert.strictEqual(prefs.sandbox, true);
        assert.strictEqual(prefs.preload, '/app/preload.js');
    });

    // The preload parses these back (preload.ts); its names are copied there by hand.
    it('hands the preload the version, whether the store is encrypted, whether the disk is served and its trash\'s name', () => {
        assert.deepEqual(prefs.additionalArguments, ['--sv-version=1.2.3', '--sv-storage-encrypted=false', '--sv-disk-served=true', '--sv-trash-name=the Trash']);
    });

    it('sets nothing else', () => {
        assert.deepEqual(Object.keys(prefs).sort(),
            ['additionalArguments', 'contextIsolation', 'navigateOnDragDrop', 'nodeIntegration', 'preload', 'sandbox']);
    });
});
