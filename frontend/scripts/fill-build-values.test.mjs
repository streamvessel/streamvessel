import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extensionBuildConfig, fillBuildValues } from './fill-build-values.mjs';

const GA4_OFF = 'ga4:{measurementId:"",apiSecret:"",enabled:!1,siteUrl:"https://x.test"}';
const EMPTY = `const e={production:!0,google:{driveClientId:""},github:{clientId:"",appSlug:""},${GA4_OFF},features:{}};`;
const WEB = { google: { driveClientId: 'drive-id' }, github: { clientId: 'github-id', appSlug: 'app' } };
const EXTENSION = { ...WEB, ga4: { measurementId: 'G-TEST1', apiSecret: 'made-up' } };
const SIGN_IN = 'google:{driveClientId:"drive-id"},github:{clientId:"github-id",appSlug:"app"}';
const build = source => new Map([['other.js', 'const a=1;'], ['main.js', source]]);

test('fills the values in, turns analytics on and leaves the rest alone', () => {
    const { name, source } = fillBuildValues(build(EMPTY), EXTENSION);
    assert.equal(name, 'main.js');
    assert.equal(source, `const e={production:!0,${SIGN_IN},ga4:{measurementId:"G-TEST1",apiSecret:"made-up",enabled:!0,siteUrl:"https://x.test"},features:{}};`);
});

test('leaves analytics off without analytics values', () => {
    const { source } = fillBuildValues(build(EMPTY), WEB);
    assert.equal(source, `const e={production:!0,${SIGN_IN},${GA4_OFF},features:{}};`);
});

test('reads strings the minifier wrote as template literals', () => {
    const { source } = fillBuildValues(build(EMPTY.replaceAll('"', '`')), EXTENSION);
    assert.match(source, /siteUrl:`https:\/\/x\.test`/);
});

test('a service with only empty values stays out of the build', () => {
    const none = { google: { driveClientId: '' }, github: { clientId: '', appSlug: '' }, ga4: { measurementId: '', apiSecret: '' } };
    assert.equal(fillBuildValues(build(EMPTY), none).source, EMPTY);
    const { source } = fillBuildValues(build(EMPTY), { ...EXTENSION, github: none.github });
    assert.match(source, /google:\{driveClientId:"drive-id"\},github:\{clientId:"",appSlug:""\},ga4:\{measurementId:"G-TEST1"/);
});

test('a service with only some of its values fails', () => {
    assert.throws(() => fillBuildValues(build(EMPTY), { ...EXTENSION, ga4: { measurementId: 'G-TEST1', apiSecret: '' } }), /part of ga4: apiSecret/);
    assert.throws(() => fillBuildValues(build(EMPTY), { ...WEB, github: { clientId: 'github-id', appSlug: '' } }), /part of github: appSlug/);
});

test('a value left out or misspelled fails', () => {
    assert.throws(() => fillBuildValues(build(EMPTY), { ...WEB, google: { driveClientID: 'drive-id' } }), /no google driveClientId/);
    assert.throws(() => fillBuildValues(build(EMPTY), { github: WEB.github }), /no google driveClientId/);
});

test('a build that changed shape fails', () => {
    assert.throws(() => fillBuildValues(build('const a=1;'), WEB), /found 0/);
    assert.throws(() => fillBuildValues(build(EMPTY + EMPTY), WEB), /found 2/);
});

test('an extension with no or a wrong address of its uninstall page fails', () => {
    for (const url of [undefined, 'example.com/uninstalled']) {
        assert.throws(() => extensionBuildConfig(url), /no extension uninstallFeedbackUrl/);
    }
});

test("'' leaves the uninstall page off, as the source has it", () => {
    assert.equal(extensionBuildConfig(''), null);
});
