// node --test: run by `pnpm run test:extension-worker`. The extension build leaves *.test.mjs out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UNINSTALL_FEEDBACK } from './build-config.js';
import { extensionBuildConfig } from '../../scripts/fill-build-values.mjs';
import {
    INSTALL_AT_KEY,
    daysSinceInstallBucket,
    recordInstallAt,
    refreshUninstallUrl,
    uninstallUrl
} from './uninstall-url.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 9, 28, 12);
const ON = { enabled: true, url: 'https://example.com/uninstalled' };

/** A chrome global recording the URLs the worker sets; `listeners` keeps what it registered. */
function fakeChrome(store = {}) {
    const uninstallUrls = [];
    const listeners = {};
    const on = name => ({ addListener: fn => { listeners[name] = fn; } });
    globalThis.chrome = {
        runtime: {
            lastError: undefined,
            getManifest: () => ({ version: '1.10.0' }),
            getURL: path => `chrome-extension://test/${path}`,
            setUninstallURL: (url, done) => { uninstallUrls.push(url); done?.(); },
            requestUpdateCheck: () => undefined,
            onInstalled: on('installed'),
            onUpdateAvailable: on('updateAvailable')
        },
        storage: {
            local: {
                get: async key => (key in store ? { [key]: store[key] } : {}),
                set: async (items, done) => { Object.assign(store, items); done?.(); },
                remove: async key => { delete store[key]; }
            }
        },
        alarms: { get: (_name, cb) => cb({}), create: () => undefined, onAlarm: on('alarm') },
        tabs: { create: (_opts, cb) => cb?.() },
        action: { onClicked: on('clicked') }
    };
    globalThis.self = { addEventListener: () => undefined };
    return { store, uninstallUrls, listeners };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test('the install age is bucketed as 0, 1, 2-7, 8-30, 31+', () => {
    // A clock set back after install (-3) reads as a fresh install, not as no bucket.
    for (const [days, bucket] of [[0, '0'], [0.99, '0'], [1, '1'], [1.99, '1'], [2, '2-7'], [7.99, '2-7'],
        [8, '8-30'], [30.99, '8-30'], [31, '31+'], [400, '31+'], [-3, '0']]) {
        assert.equal(daysSinceInstallBucket(NOW - days * DAY, NOW), bucket, `${days} days`);
    }
});

test('the page is told the version and the bucket, and nothing else', () => {
    const url = new URL(uninstallUrl({ feedback: ON, version: '1.10.0', installAt: NOW - 3 * DAY, now: NOW }));
    assert.equal(url.origin + url.pathname, 'https://example.com/uninstalled');
    assert.deepEqual([...url.searchParams], [['version', '1.10.0'], ['days_since_install', '2-7']]);
});

test('with no install time the age is left out rather than guessed', () => {
    const url = new URL(uninstallUrl({ feedback: ON, version: '1.10.0', installAt: undefined, now: NOW }));
    assert.deepEqual([...url.searchParams], [['version', '1.10.0']]);
});

test('a build with the switch off, or no address, opens no page', () => {
    const answer = feedback => uninstallUrl({ feedback, version: '1.10.0', installAt: NOW, now: NOW });
    assert.equal(answer({ enabled: false, url: 'https://example.com/uninstalled' }), '');
    assert.equal(answer({ enabled: true, url: '' }), '');
});

test('a build of its own reports to its own address', () => {
    const url = uninstallUrl({ feedback: { enabled: true, url: 'https://example.com/bye?from=ext' },
        version: '2.0.0', installAt: NOW, now: NOW });
    assert.equal(url, 'https://example.com/bye?from=ext&version=2.0.0&days_since_install=0');
});

test('a build opens no page until its owner fills one in', async () => {
    assert.deepEqual(UNINSTALL_FEEDBACK, { enabled: false, url: '' });
    const filled = await import(`data:text/javascript,${encodeURIComponent(extensionBuildConfig(ON.url))}`);
    assert.deepEqual(filled.UNINSTALL_FEEDBACK, ON);
});

test('the install-time key is the one the app uses', () => {
    assert.match(readFileSync(new URL('../app/service/onboarding-state.service.ts', import.meta.url), 'utf8'),
        new RegExp(`INSTALL_AT_KEY\\s*=\\s*'${INSTALL_AT_KEY}'`));
});

test('refreshUninstallUrl clears the URL when the build has it off', async () => {
    const { uninstallUrls } = fakeChrome({ extension_install_at: Date.now() });
    await refreshUninstallUrl({ enabled: false, url: '' });
    assert.deepEqual(uninstallUrls, ['']);
});

test('refreshUninstallUrl sets the page with the stored install age', async () => {
    const { uninstallUrls } = fakeChrome({ extension_install_at: Date.now() - 40 * DAY });
    await refreshUninstallUrl(ON);
    assert.deepEqual(uninstallUrls, ['https://example.com/uninstalled?version=1.10.0&days_since_install=31%2B']);
});

test('recordInstallAt stores the install time', async () => {
    const { store } = fakeChrome();
    await recordInstallAt(NOW);
    assert.equal(store.extension_install_at, NOW);
});

test('background.js renews the URL on start, on install and on the alarm', async () => {
    const { store, uninstallUrls, listeners } = fakeChrome();
    await import('./background.js');
    await settle();
    assert.equal(uninstallUrls.length, 1, 'a worker start sets the URL');

    listeners.installed({ reason: 'install' });
    await settle();
    assert.equal(typeof store.extension_install_at, 'number', 'an install seeds the install time');
    assert.equal(uninstallUrls.length, 2, 'an install sets the URL');

    listeners.alarm({ name: 'sv-update-check' });
    await settle();
    assert.equal(uninstallUrls.length, 3, 'the alarm sets the URL');

    listeners.alarm({ name: 'some-other-alarm' });
    await settle();
    assert.equal(uninstallUrls.length, 3, 'another alarm leaves the URL alone');
    assert.deepEqual([...new Set(uninstallUrls)], [''], 'the page is off until a build fills it in');
});
