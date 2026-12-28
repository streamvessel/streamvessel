import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import {
    handleViewerScheme, registerViewerScheme, VIEWER_CSP, VIEWER_ORIGIN, VIEWER_SCHEME, viewerFile, viewerResponse,
} from './viewer-protocol';

const REPO = path.join(__dirname, '..', '..');

describe('viewerFile', () => {
    it('names the files the viewer pages load', () => {
        for (const file of ['/assets/pdf-viewer/viewer.html', '/assets/pdf-viewer/viewer.js',
            '/assets/pdf-viewer/viewer.css', '/assets/pdfjs/web/pdf_viewer.css',
            '/assets/office-viewer/viewer.html', '/assets/office-viewer/viewer.js',
            '/assets/office-viewer/viewer.css', '/assets/media-viewer/image.html',
            '/assets/media-viewer/media.html', '/assets/media-viewer/frame.js', '/assets/media-viewer/frame.css',
            '/assets/media-viewer/legacy.html', '/assets/media-viewer/legacy.js', '/assets/media-viewer/avbridge-player.js',
            '/assets/libav/avbridge/libav-avbridge.mjs', '/assets/libav/avbridge/libav-6.8.8.0-avbridge.wasm.mjs',
            '/assets/libav/avbridge/libav-6.8.8.0-avbridge.wasm.js', '/assets/libav/avbridge/libav-6.8.8.0-avbridge.wasm.wasm']) {
            assert.equal(viewerFile(`${VIEWER_ORIGIN}${file}`), file);
        }
    });

    it('refuses the rest of the renderer, other hosts and other schemes', () => {
        for (const url of [
            `${VIEWER_ORIGIN}/index.html`,
            `${VIEWER_ORIGIN}/assets/pdfjs/build/pdf.min.mjs`,
            `${VIEWER_ORIGIN}/assets/pdf-viewer/../../index.html`,
            `${VIEWER_ORIGIN}/assets/pdf-viewer/%2e%2e/%2e%2e/index.html`,
            `${VIEWER_ORIGIN}/assets/pdf-viewer/`,
            `${VIEWER_ORIGIN}/assets/media-viewer/`,
            `${VIEWER_ORIGIN}/assets/media-viewer/../../index.html`,
            // libav's folder serves libav's files alone.
            `${VIEWER_ORIGIN}/assets/libav/avbridge/COPYING.LGPLv2.1`,
            `${VIEWER_ORIGIN}/assets/libav/avbridge/other.mjs`,
            `${VIEWER_ORIGIN}/assets/libav/avbridge/libav-x.mjs.map`,
            `${VIEWER_ORIGIN}/assets/libav/avbridge/libav-%2e%2e%2findex.mjs`,
            `${VIEWER_ORIGIN}/assets/libav/libav-avbridge.mjs`,
            `${VIEWER_ORIGIN}/assets/libav/avbridge/sub/libav-avbridge.mjs`,
            'sv-viewer://other/assets/pdf-viewer/viewer.html',
            'file:///assets/pdf-viewer/viewer.html',
            'not a url',
        ]) {
            assert.equal(viewerFile(url), null, url);
        }
    });
});

describe('viewerResponse', () => {
    let root: string;

    before(async () => {
        root = await mkdtemp(path.join(os.tmpdir(), 'sv-viewer-'));
        await mkdir(path.join(root, 'assets', 'pdf-viewer'), { recursive: true });
        await writeFile(path.join(root, 'assets', 'pdf-viewer', 'viewer.html'), '<p>viewer</p>');
        await writeFile(path.join(root, 'index.html'), '<p>the app</p>');
    });

    after(() => rm(root, { recursive: true, force: true }));

    it('serves a viewer file with its type and the viewer\'s own policy', async () => {
        const response = await viewerResponse(root, `${VIEWER_ORIGIN}/assets/pdf-viewer/viewer.html`);
        assert.equal(response.status, 200);
        assert.equal(await response.text(), '<p>viewer</p>');
        assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
        assert.equal(response.headers.get('content-security-policy'), VIEWER_CSP);
    });

    it('lets a frame read libav\'s files across origins, and nothing else', async () => {
        await mkdir(path.join(root, 'assets', 'libav', 'avbridge'), { recursive: true });
        await writeFile(path.join(root, 'assets', 'libav', 'avbridge', 'libav-6.8.8.0-avbridge.wasm.wasm'), 'wasm');
        const libav = await viewerResponse(root, `${VIEWER_ORIGIN}/assets/libav/avbridge/libav-6.8.8.0-avbridge.wasm.wasm`);
        assert.equal(libav.status, 200);
        assert.equal(libav.headers.get('content-type'), 'application/wasm');
        assert.equal(libav.headers.get('access-control-allow-origin'), '*');
        assert.equal(libav.headers.get('content-security-policy'), VIEWER_CSP);
        const page = await viewerResponse(root, `${VIEWER_ORIGIN}/assets/pdf-viewer/viewer.html`);
        assert.equal(page.headers.get('access-control-allow-origin'), null);
    });

    it('answers 404 for the app itself, and for a viewer file the build left out', async () => {
        assert.equal((await viewerResponse(root, `${VIEWER_ORIGIN}/index.html`)).status, 404);
        assert.equal((await viewerResponse(root, `${VIEWER_ORIGIN}/assets/pdf-viewer/viewer.js`)).status, 404);
    });

    // standard is what resolves the page's 'self' and its ../pdfjs stylesheet.
    it('registers a standard, secure scheme whose handler serves the renderer root', async () => {
        const privileged: unknown[] = [];
        const handlers = new Map<string, (request: Request) => Promise<Response>>();
        const protocol = {
            registerSchemesAsPrivileged: (schemes: unknown[]) => privileged.push(...schemes),
            handle: (scheme: string, handler: (request: Request) => Promise<Response>) => handlers.set(scheme, handler),
        };
        registerViewerScheme(protocol);
        handleViewerScheme(protocol, root);
        assert.deepEqual(privileged, [{
            scheme: VIEWER_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
        }]);
        const response = await handlers.get(VIEWER_SCHEME)!(new Request(`${VIEWER_ORIGIN}/assets/pdf-viewer/viewer.html`));
        assert.equal(await response.text(), '<p>viewer</p>');
    });
});

describe('the pages the renderer frames', () => {
    // The renderer cannot import this module, so it spells the scheme out (sandboxedViewerPage)
    // and each viewer its page.
    const viewers = path.join(REPO, 'src', 'app', 'sv', 'common', 'components', 'viewers');
    for (const viewer of ['pdf-viewer', 'office-viewer']) {
        it(`serves ${viewer}`, async () => {
            const shared = await readFile(path.join(viewers, 'sandboxed-frame-fetch.ts'), 'utf8');
            const source = await readFile(path.join(viewers, viewer, `${viewer}.component.ts`), 'utf8');
            const page = /export const \w+_VIEWER_PAGE = '([^']+)'/.exec(source)?.[1];
            const desktop = /desktopApp\(\) \? `([^`]+)`/.exec(shared)?.[1];
            assert.ok(page && desktop, `${viewer}'s page reads as expected`);
            assert.notEqual(viewerFile(desktop.replace('${page}', page)), null);
        });
    }

    it('serves the image and media pages', async () => {
        const shared = await readFile(path.join(viewers, 'sandboxed-frame-fetch.ts'), 'utf8');
        const protocol = await readFile(path.join(viewers, 'framed', 'frame-protocol.ts'), 'utf8');
        const desktop = /desktopApp\(\) \? `([^`]+)`/.exec(shared)?.[1];
        const pages = [...protocol.matchAll(/export const (?:IMAGE|MEDIA|LEGACY)_VIEWER_PAGE = '([^']+)'/g)].map(m => m[1]);
        assert.ok(desktop);
        assert.equal(pages.length, 3, 'the three pages read as expected');
        for (const page of pages) {
            assert.notEqual(viewerFile(desktop.replace('${page}', page)), null, page);
        }
    });
});

describe('the viewer page\'s policy', () => {
    // One policy for the page in every build: its <meta>, which the desktop scheme serves as is,
    // and the extension manifest's sandbox entry, with the one directive a <meta> cannot carry.
    const directives = (policy: string) => policy.split(';').map(d => d.trim()).filter(Boolean);

    // The manifest has one sandbox policy for every sandboxed page, so each page states that one.
    for (const viewer of ['pdf-viewer', 'office-viewer']) {
        it(`is the extension manifest\'s sandbox policy for ${viewer}, and the desktop header adds only the sandbox`, async () => {
            const html = await readFile(path.join(REPO, 'src', viewer, 'viewer.html'), 'utf8');
            const meta = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
            assert.ok(meta, 'the page states its policy');
            const manifest = JSON.parse(await readFile(path.join(REPO, 'src', 'extension', 'manifest.json'), 'utf8'));
            assert.deepEqual(directives(manifest.content_security_policy.sandbox), [VIEWER_CSP, ...directives(meta[1])]);
            assert.ok(manifest.sandbox.pages.includes(`assets/${viewer}/viewer.html`), 'the manifest sandboxes the page');
        });
    }
});

describe('the image and media pages\' policy', () => {
    // Desktop only, so no manifest entry: each page's <meta> is its whole policy, with the sandbox
    // header the scheme adds. The element loads a link, a Blob made into an object URL in the
    // frame, or This PC's svfile:, and the page runs its one script and nothing else.
    const directives = (policy: string) => new Map(policy.split(';').map(d => d.trim()).filter(Boolean)
        .map(d => [d.split(/\s+/)[0], d.split(/\s+/).slice(1).sort().join(' ')] as const));
    const expected = new Map([
        ['default-src', "'none'"],
        ['script-src', "'self'"],
        ['style-src', "'self'"],
        ['img-src', 'blob: http: https: svfile:'],
        ['media-src', 'blob: http: https: svfile:'],
        ['connect-src', "'none'"],
        ['form-action', "'none'"],
        ['base-uri', "'none'"],
    ]);

    for (const page of ['image', 'media']) {
        it(`holds ${page}.html to its own policy, outside the extension manifest`, async () => {
            const html = await readFile(path.join(REPO, 'src', 'media-viewer', `${page}.html`), 'utf8');
            const meta = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
            assert.ok(meta, 'the page states its policy');
            assert.deepEqual(directives(meta[1]), expected);
            assert.match(html, /<script src="frame\.js" defer><\/script>/);
            const manifest = JSON.parse(await readFile(path.join(REPO, 'src', 'extension', 'manifest.json'), 'utf8'));
            assert.ok(!manifest.sandbox.pages.some((p: string) => p.includes('media-viewer')), 'the extension does not frame it');
        });
    }

    // The AVI/WMV player runs scripts from blob: (libav's worker) and compiles wasm, and reaches
    // only its own scheme ('self'), never the network: the app relays its reads.
    it('holds legacy.html to its own policy: wasm and a blob: worker, and no network but its own scheme', async () => {
        const html = await readFile(path.join(REPO, 'src', 'media-viewer', 'legacy.html'), 'utf8');
        const meta = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
        assert.ok(meta, 'the page states its policy');
        assert.deepEqual(directives(meta[1]), new Map([
            ['default-src', "'none'"],
            ['script-src', "'self' 'wasm-unsafe-eval' blob:"],
            ['worker-src', 'blob:'],
            ['style-src', "'self' 'unsafe-inline'"],
            ['img-src', 'blob: data:'],
            ['media-src', 'blob:'],
            ['connect-src', "'self'"],
            ['form-action', "'none'"],
            ['base-uri', "'none'"],
        ]));
    });
});
