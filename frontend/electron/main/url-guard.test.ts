import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { frameMayLoad, isExternallyOpenable, isLocalRendererUrl, isRendererIndexUrl } from './url-guard';

const WIN_ROOT = 'C:\\Users\\Ann\\AppData\\Local\\Programs\\Stream Vessel\\resources\\app.asar\\dist\\electron';
const WIN_INDEX = `${WIN_ROOT}\\index.html`;
const WIN_URL = 'file:///C:/Users/Ann/AppData/Local/Programs/Stream%20Vessel/resources/app.asar/dist/electron';
const POSIX_ROOT = '/opt/Stream Vessel/resources/app.asar/dist/electron';
const POSIX_INDEX = `${POSIX_ROOT}/index.html`;
const POSIX_URL = 'file:///opt/Stream%20Vessel/resources/app.asar/dist/electron';

describe('isLocalRendererUrl', () => {
    const win = (url: string) => isLocalRendererUrl(url, WIN_ROOT, 'win32');
    const posix = (url: string) => isLocalRendererUrl(url, POSIX_ROOT, 'linux');

    it('accepts the bundled renderer, with or without a route', () => {
        assert.strictEqual(win(`${WIN_URL}/index.html`), true);
        assert.strictEqual(win(`${WIN_URL}/index.html#/s3-explorer?open=1`), true);
        assert.strictEqual(posix(`${POSIX_URL}/index.html`), true);
        assert.strictEqual(posix(`${POSIX_URL}/assets/x.html#/a`), true);
    });

    // Windows names a folder however it was typed: Chromium uppercases the drive letter, and a
    // URL may carry a backslash, which the URL parser reads as a slash for file:.
    it('reads a Windows path without regard to case or slash direction', () => {
        assert.strictEqual(win('file:///c:/users/ann/appdata/local/programs/stream%20vessel/resources/app.asar/dist/electron/index.html'), true);
        assert.strictEqual(win('file:///C:\\Users\\Ann\\AppData\\Local\\Programs\\Stream%20Vessel\\resources\\app.asar\\dist\\electron\\index.html'), true);
        assert.strictEqual(isLocalRendererUrl(`${WIN_URL}/index.html`, `${WIN_ROOT}\\`, 'win32'), true);
    });

    it('keeps case on other platforms, where it names another folder', () => {
        assert.strictEqual(posix('file:///opt/stream%20vessel/resources/app.asar/dist/electron/index.html'), false);
    });

    // The pin itself: a dropped file, a downloaded page or anything else on the disk is a file:
    // URL with no host, and none of them is the app.
    it('refuses a file: URL outside the bundle', () => {
        assert.strictEqual(win('file:///C:/Users/Ann/Downloads/evil.html'), false);
        assert.strictEqual(win(`${WIN_URL}-evil/index.html`), false);
        assert.strictEqual(win(`${WIN_URL}`), false);
        assert.strictEqual(win('file:///D:/Users/Ann/AppData/Local/Programs/Stream%20Vessel/resources/app.asar/dist/electron/index.html'), false);
        assert.strictEqual(posix('file:///tmp/evil.html'), false);
        assert.strictEqual(posix('file:///etc/passwd'), false);
        assert.strictEqual(posix(`${POSIX_URL}x/index.html`), false);
    });

    it('refuses a path that climbs out of the bundle', () => {
        assert.strictEqual(posix(`${POSIX_URL}/../../evil.html`), false);
        assert.strictEqual(posix(`${POSIX_URL}/%2e%2e/%2e%2e/evil.html`), false);
        assert.strictEqual(posix(`${POSIX_URL}/..%2F..%2Fevil.html`), false);
        assert.strictEqual(win(`${WIN_URL}/..%5C..%5Cevil.html`), false);
        assert.strictEqual(posix(`${POSIX_URL}/%E0%A4%A.html`), false);
    });

    // On Windows a UNC path reaches a remote SMB host while the preload is still attached,
    // handing over window.electronAPI.
    it('rejects a UNC path masquerading as file://', () => {
        assert.strictEqual(win('file://attacker.example/share/x.html'), false);
        assert.strictEqual(win('file://10.0.0.5/share/x.html'), false);
        assert.strictEqual(win('file:////attacker.example/share/x.html'), false);
    });

    // Not a UNC path: the WHATWG parser normalizes a `localhost` file host away entirely.
    it('accepts the localhost file host, which normalizes to no host', () => {
        assert.strictEqual(posix('file://localhost/opt/Stream%20Vessel/resources/app.asar/dist/electron/index.html'), true);
    });

    it('rejects remote and script schemes', () => {
        assert.strictEqual(win('https://streamvessel.com'), false);
        assert.strictEqual(win('http://127.0.0.1:4200'), false);
        assert.strictEqual(win('javascript:alert(1)'), false);
        assert.strictEqual(win('data:text/html,<script>x</script>'), false);
        assert.strictEqual(win('sv-viewer://pdf/viewer.html'), false);
    });

    it('rejects malformed input', () => {
        assert.strictEqual(win('not a url'), false);
        assert.strictEqual(win(''), false);
    });
});

describe('isRendererIndexUrl', () => {
    it('accepts the bundle\'s index.html, whatever its route', () => {
        assert.strictEqual(isRendererIndexUrl(`${WIN_URL}/index.html`, WIN_INDEX, 'win32'), true);
        assert.strictEqual(isRendererIndexUrl(`${WIN_URL}/index.html#/s3-explorer`, WIN_INDEX, 'win32'), true);
        assert.strictEqual(isRendererIndexUrl(`${POSIX_URL}/index.html#/`, POSIX_INDEX, 'linux'), true);
    });

    it('refuses any other page, inside the bundle or not', () => {
        assert.strictEqual(isRendererIndexUrl(`${WIN_URL}/assets/other.html`, WIN_INDEX, 'win32'), false);
        assert.strictEqual(isRendererIndexUrl(`${POSIX_URL}/pdf-viewer/viewer.html`, POSIX_INDEX, 'linux'), false);
        assert.strictEqual(isRendererIndexUrl('file:///tmp/index.html', POSIX_INDEX, 'linux'), false);
        assert.strictEqual(isRendererIndexUrl('sv-viewer://pdf/viewer.html', POSIX_INDEX, 'linux'), false);
        assert.strictEqual(isRendererIndexUrl('about:blank', POSIX_INDEX, 'linux'), false);
        assert.strictEqual(isRendererIndexUrl('', POSIX_INDEX, 'linux'), false);
    });
});

describe('frameMayLoad', () => {
    const win = (url: string) => frameMayLoad(url, WIN_ROOT, 'win32');
    const posix = (url: string) => frameMayLoad(url, POSIX_ROOT, 'linux');

    // The hole the main window's guard left open: a frame in the page (a viewer, or anything markup
    // could inject) loading a page from the disk beside the app.
    it('refuses a file: URL outside the bundle, as the main window does', () => {
        assert.strictEqual(posix('file:///tmp/evil.html'), false);
        assert.strictEqual(posix(`${POSIX_URL}/../../evil.html`), false);
        assert.strictEqual(win('file:///C:/Users/Ann/Downloads/evil.html'), false);
        assert.strictEqual(win('file://attacker.example/share/x.html'), false);
        assert.strictEqual(win('file:////attacker.example/share/x.html'), false);
    });

    it('lets a frame load the bundle\'s own files', () => {
        assert.strictEqual(posix(`${POSIX_URL}/assets/page.html`), true);
        assert.strictEqual(win(`${WIN_URL}/index.html`), true);
    });

    // Not this check's to refuse: the viewers' own pages, the frames a page makes for itself, and
    // the remote pages the renderer's CSP (frame-src) already decides about.
    it('leaves every other scheme alone', () => {
        for (const url of ['sv-viewer://pdf/viewer.html', 'about:blank', 'about:srcdoc', 'blob:file:///abc',
            'data:text/html,x', 'https://example.com/']) {
            assert.strictEqual(posix(url), true, url);
        }
    });

    it('refuses what does not parse', () => {
        assert.strictEqual(posix('not a url'), false);
        assert.strictEqual(posix(''), false);
    });
});

describe('isExternallyOpenable', () => {
    it('allows the browser-openable schemes', () => {
        assert.strictEqual(isExternallyOpenable('https://example.com/x'), true);
        assert.strictEqual(isExternallyOpenable('http://example.com'), true);
        assert.strictEqual(isExternallyOpenable('mailto:a@b.com'), true);
    });

    it('refuses anything that could execute or read locally', () => {
        assert.strictEqual(isExternallyOpenable('file:///etc/passwd'), false);
        assert.strictEqual(isExternallyOpenable('javascript:alert(1)'), false);
        assert.strictEqual(isExternallyOpenable('not a url'), false);
    });
});
