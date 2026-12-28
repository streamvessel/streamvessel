import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findEnvironmentObjects, patchEnvironmentInBundle } from './patch-environment';

// Shaped like the real emit: a webpack module exporting one const, with the
// environment object inlined verbatim. A `}` inside a string value and an
// escaped quote are both present on purpose — a naive brace scan ends early on
// the first and mis-tracks quoting on the second.
const PREFIX = '"use strict";i.d(T,{c:()=>v});const v=';
const ENV_LITERAL = '{production:!0,target:"extension",backEndUrl:"https://app.streamvessel.com",'
    + 'note:"a } and a \\" inside a string",'
    + 'ga4:{measurementId:"G-REAL",apiSecret:"real-secret",enabled:!0},'
    + 'features:{DISABLE_CSRF:!0}}';
const SUFFIX = ',oe=5;function q(){return v.target}';
const BUNDLE = PREFIX + ENV_LITERAL + SUFFIX;

const PAYLOAD = {
    production: true,
    target: 'extension',
    ga4: { measurementId: 'G-E2ETESTONLY', apiSecret: 'placeholder' },
};

describe('findEnvironmentObjects', () => {
    it('bounds the whole literal, nested objects and awkward strings included', () => {
        const [only] = findEnvironmentObjects(BUNDLE);
        assert.equal(BUNDLE.slice(only.start, only.end + 1), ENV_LITERAL);
    });

    // The module id and the local name are minification artifacts; they change
    // on every build, so neither can be part of the anchor.
    it('does not depend on the minified variable name', () => {
        const renamed = '"use strict";i.d(T,{c:()=>Qz});const Qz=' + ENV_LITERAL + ';';
        assert.equal(findEnvironmentObjects(renamed).length, 1);
    });

    it('matches a non-production environment too', () => {
        assert.equal(findEnvironmentObjects('const v={production:!1,target:"web",backEndUrl:"x"};').length, 1);
    });

    it('matches strings written as template literals, as esbuild 0.28.2 writes them', () => {
        assert.equal(findEnvironmentObjects('var v={production:!0,target:`extension`,backEndUrl:`x`};').length, 1);
    });

    it('finds nothing when the source has no environment object', () => {
        assert.deepEqual(findEnvironmentObjects('const a={foo:1,bar:{baz:2}};'), []);
    });

    it('keeps scanning past the first hit', () => {
        assert.equal(findEnvironmentObjects(BUNDLE + BUNDLE).length, 2);
    });

    it('throws when the object is never closed', () => {
        assert.throws(
            () => findEnvironmentObjects(PREFIX + '{production:!0,target:"extension",backEndUrl:"x"'),
            /unterminated/i,
        );
    });
});

describe('patchEnvironmentInBundle', () => {
    it('swaps the literal, leaves the rest byte-identical, and returns only that file', () => {
        const files = new Map([
            ['main.834a48d2.js', BUNDLE],
            ['background.js', 'chrome.runtime.onInstalled.addListener(()=>{});'],
        ]);
        const patched = patchEnvironmentInBundle(files, PAYLOAD);

        assert.deepEqual([...patched.keys()], ['main.834a48d2.js']);
        assert.equal(patched.get('main.834a48d2.js'), PREFIX + JSON.stringify(PAYLOAD) + SUFFIX);
    });

    it('throws when no file matched', () => {
        assert.throws(() => patchEnvironmentInBundle(new Map([['main.js', 'const a=1;']]), PAYLOAD), /found 0/);
    });

    it('throws when more than one match exists', () => {
        const many = new Map([['main.js', BUNDLE], ['other.js', BUNDLE]]);
        assert.throws(() => patchEnvironmentInBundle(many, PAYLOAD), /found 2/);
    });
});
