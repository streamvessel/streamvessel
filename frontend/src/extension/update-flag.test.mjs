// node --test: run by `pnpm run test:extension-worker`. The extension build leaves *.test.mjs out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UPDATED_PENDING_KEY, recordExtensionUpdated } from './update-flag.js';

const INSTALLED = '1.10.0';

/** A chrome global over `store`, at version INSTALLED. */
function fakeChrome(store = {}) {
    globalThis.chrome = {
        runtime: { getManifest: () => ({ version: INSTALLED }) },
        storage: {
            local: {
                get: async key => (key in store ? { [key]: store[key] } : {}),
                set: async items => { Object.assign(store, items); },
                remove: async key => { delete store[key]; }
            }
        }
    };
    return store;
}

test('an update records the previous version and the installed one', async () => {
    const store = fakeChrome();
    await recordExtensionUpdated('1.9.0');
    assert.deepEqual(store[UPDATED_PENDING_KEY], { from: '1.9.0', to: INSTALLED });
});

test('a second update before the app starts keeps the first from', async () => {
    const store = fakeChrome({ [UPDATED_PENDING_KEY]: { from: '1.8.0', to: '1.9.0' } });
    await recordExtensionUpdated('1.9.0');
    assert.deepEqual(store[UPDATED_PENDING_KEY], { from: '1.8.0', to: INSTALLED });
});

test('a reload at the same version keeps a pending from', async () => {
    const store = fakeChrome({ [UPDATED_PENDING_KEY]: { from: '1.8.0', to: '1.9.0' } });
    await recordExtensionUpdated(INSTALLED);
    assert.deepEqual(store[UPDATED_PENDING_KEY], { from: '1.8.0', to: INSTALLED });
});

test('a reload at the same version with nothing pending records nothing', async () => {
    const store = fakeChrome();
    await recordExtensionUpdated(INSTALLED);
    assert.equal(UPDATED_PENDING_KEY in store, false);
});

test('a rollback to the pending from clears the flag', async () => {
    const store = fakeChrome({ [UPDATED_PENDING_KEY]: { from: INSTALLED, to: '2.0.0' } });
    await recordExtensionUpdated('2.0.0');
    assert.equal(UPDATED_PENDING_KEY in store, false);
});

test('no previous version records nothing', async () => {
    const store = fakeChrome();
    await recordExtensionUpdated(undefined);
    assert.equal(UPDATED_PENDING_KEY in store, false);
});

test('a storage failure is swallowed', async () => {
    fakeChrome();
    globalThis.chrome.storage.local.get = async () => { throw new Error('storage down'); };
    await assert.doesNotReject(recordExtensionUpdated('1.9.0'));
});
