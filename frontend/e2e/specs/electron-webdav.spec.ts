import * as http from 'node:http';
import type { Page } from '@playwright/test';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { sel, rowByName } from '../helpers/selectors';
import { pickConnectionType } from '../helpers/connection-dialog';
import { VIEWS } from '../helpers/explorer-views';
import {
    seedWebDavShare, waitForWebDav, webDavExists,
    WEBDAV_SERVER, WEBDAV_SERVER_PASSWORD, WEBDAV_SERVER_USER,
} from '../helpers/webdav-server';
import { sendHeldDelete } from '../helpers/explorer';

/**
 * WebDAV in the desktop app, against the REAL Apache mod_dav from docker-compose.
 *
 * That server sends no CORS headers at all, and PROPFIND, MKCOL and DELETE with an
 * Authorization header are exactly the requests a browser would preflight. They work because
 * Electron does not apply CORS to a page loaded from file://: no Origin header, no preflight,
 * every response readable. Nothing in the app lifts CORS, so the last test asserts that
 * behaviour directly and fails first if an Electron upgrade changes it.
 */

const NAME = 'Desktop DAV';

test.beforeAll(async () => {
    resetUserData();
    await waitForWebDav();
});

test.beforeEach(async () => {
    await seedWebDavShare([
        { path: 'docs/' },
        { path: 'docs/report.pdf', body: 'a report' },
        { path: 'notes.txt', body: 'hello from mod_dav' },
    ]);
});

test.afterAll(() => {
    resetUserData();
});

/** The desktop build has no "where to save" step for a device-only connector; tolerate both. */
async function openWebDavDialog(page: Page): Promise<void> {
    await pickConnectionType(page, 'webdav');
    const chooser = page.locator(sel.chooseDeviceConnection);
    const form = page.locator('#webdav-url');
    await expect(chooser.or(form)).toBeVisible();
    if (await chooser.isVisible()) {
        await chooser.click();
    }
    await expect(form).toBeVisible();
    // The dialog focuses its first field on a timer once its open animation starts. Filling
    // before that timer fires lets it steal focus mid-fill, so a later field's text lands in
    // the address and Test never enables: wait for the focus to arrive first.
    await expect(form).toBeFocused();
}

async function fillAndTest(page: Page, password: string): Promise<void> {
    await page.locator('#webdav-url').fill(WEBDAV_SERVER);
    await page.locator('#webdav-username').fill(WEBDAV_SERVER_USER);
    await page.locator('#webdav-password').fill(password);
    await page.locator('#webdav-name').fill(NAME);
    await page.locator(sel.webdavTest).click();
    // Re-enabled exactly when test() settles; a dialog stuck on a 401 challenge never does.
    await expect(page.locator(sel.webdavTest), 'Test never finished').toBeEnabled({ timeout: 20_000 });
}

test.describe('WebDAV in the desktop app', () => {
    test('connects, browses, and writes to a server that sends no CORS headers', async ({ appPage }) => {
        await openWebDavDialog(appPage);
        await fillAndTest(appPage, WEBDAV_SERVER_PASSWORD);
        await expect(appPage.locator(sel.webdavTested)).toBeVisible();
        await appPage.locator(sel.webdavSave).click();
        await expect(appPage.locator(rowByName(NAME))).toBeVisible();

        await appPage.locator(`${rowByName(NAME)} ${sel.connectionRowOpen}`).click();
        const view = VIEWS[1];
        await view.activate(appPage);
        await expect(appPage.locator(view.nameCell('docs'))).toBeVisible({ timeout: 20_000 });
        await expect(appPage.locator(view.nameCell('notes.txt'))).toBeVisible();

        // MKCOL, read back over WebDAV rather than from the screen.
        await appPage.locator(`${sel.feActionCreateFolder} button`).click();
        const folder = appPage.locator(sel.createFolderInput);
        await folder.pressSequentially('reports');
        await appPage.locator(sel.createFolderSubmit).click();
        await expect.poll(() => webDavExists('reports/'), { timeout: 10_000 }).toBe(true);

        // DELETE of a collection, which the server recurses.
        await appPage.locator(sel.feRowCheckbox('docs')).click();
        await appPage.locator(`${sel.feActionDelete} button`).click();
        await appPage.locator(sel.deleteConfirmAccept).click();
        await sendHeldDelete(appPage);
        await expect.poll(() => webDavExists('docs/report.pdf'), { timeout: 10_000 }).toBe(false);
    });

    /**
     * A real 401 with `WWW-Authenticate: Basic`. In a browser that can open the browser's own
     * sign-in box, and in Electron it raises app 'login'; either would leave Test hanging.
     * credentials: 'omit' keeps both out, so the dialog says the password was refused.
     */
    test('reports a password the server rejects, without hanging', async ({ appPage }) => {
        await openWebDavDialog(appPage);
        await fillAndTest(appPage, 'not-the-password');
        await expect(appPage.locator(sel.webdavError)).toContainText(/would not accept that sign-in/i);
        await expect(appPage.locator(sel.webdavSave)).toBeDisabled();
    });

    /**
     * The fact the whole feature rests on, asserted directly: a cross-origin request from the
     * renderer reads a server that sends no CORS headers, with no preflight. If an Electron
     * upgrade starts applying CORS to file://, this fails first and names the cause.
     */
    test('the renderer is not subject to CORS', async ({ appPage }) => {
        const methods: string[] = [];
        const server = http.createServer((req, res) => {
            methods.push(req.method ?? '');
            res.writeHead(req.method === 'OPTIONS' ? 401 : 207, { ETag: '"probe"' });
            res.end('<ok/>');
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address() as { port: number };
        try {
            const answer = await appPage.evaluate(async url => {
                const r = await fetch(url, { method: 'PROPFIND', credentials: 'omit',
                                             headers: { Authorization: 'Basic YTpi', Depth: '1' } });
                return { status: r.status, etag: r.headers.get('etag') };
            }, `http://127.0.0.1:${port}/`);
            expect(answer).toEqual({ status: 207, etag: '"probe"' });
            expect(methods).toEqual(['PROPFIND']);
        } finally {
            server.close();
        }
    });
});
