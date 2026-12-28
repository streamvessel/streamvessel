// node --test: run by `pnpm run test:extension-worker`. The extension build leaves *.test.mjs out.
// reopenAfterUpdateIfPending reopens the tab "Update now" closed. Its refusals are the rules here:
// a flag older than a minute, or one naming a page that is not the extension's own, opens nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const ORIGIN = 'chrome-extension://test/';
const VERSION = '1.10.0';

/** A chrome global over `store`, recording the tabs the worker opens. */
function fakeChrome(store = {}) {
    const opened = [];
    const on = () => ({ addListener: () => undefined });
    globalThis.chrome = {
        runtime: {
            lastError: undefined,
            getManifest: () => ({ version: VERSION }),
            getURL: path => `${ORIGIN}${path}`,
            setUninstallURL: (_url, done) => done?.(),
            requestUpdateCheck: () => undefined,
            onInstalled: on(),
            onUpdateAvailable: on()
        },
        storage: {
            local: {
                get: async key => (key in store ? { [key]: store[key] } : {}),
                set: async (items, done) => { Object.assign(store, items); done?.(); },
                remove: async key => { delete store[key]; }
            }
        },
        alarms: { get: (_name, cb) => cb({}), create: () => undefined, onAlarm: on() },
        tabs: { create: async opts => { opened.push(opts.url); } },
        action: { onClicked: on() }
    };
    globalThis.self = { addEventListener: () => undefined };
    return { store, opened };
}

async function reopen(store) {
    const fake = fakeChrome(store);
    await import('./background.js');
    await globalThis.reopenAfterUpdateIfPending();
    return fake;
}

test('a fresh flag reopens its page and leaves the toast for it', async () => {
    const url = `${ORIGIN}index.html#/s3-explorer`;
    const { store, opened } = await reopen({ reopenAfterUpdate: { url, requestedAt: Date.now() } });

    assert.deepEqual(opened, [url]);
    assert.equal('reopenAfterUpdate' in store, false);
    assert.equal(store.updateAppliedToast.version, VERSION);
    assert.ok(Date.now() - store.updateAppliedToast.writtenAt < 10_000);
});

// The second refusal: anything that can write to storage could otherwise make the update open its own page.
for (const [name, flag] of [
    ['a flag older than a minute', { url: `${ORIGIN}index.html`, requestedAt: Date.now() - 120_000 }],
    ['a flag naming a page outside the extension', { url: 'https://attacker.example/', requestedAt: Date.now() }],
]) {
    test(`${name} is cleared, and opens nothing`, async () => {
        const { store, opened } = await reopen({ reopenAfterUpdate: flag });

        assert.deepEqual(opened, []);
        assert.equal('reopenAfterUpdate' in store, false);
        assert.equal('updateAppliedToast' in store, false);
    });
}
