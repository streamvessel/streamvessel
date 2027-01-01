import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { sel } from '../helpers/selectors';
import { openThisPcFromConnections, setShowHiddenItems } from '../helpers/this-pc';
import { VIEWS } from '../helpers/explorer-views';
import { makeZip } from '../helpers/zip';

/**
 * This PC's reads: the disk process lists a folder and `svfile:` serves one file per token. Home is
 * a temporary folder (`app.setPath('home', …)`), so nothing reads the runner's own.
 *
 * The main-process switch is on for Windows alone; an unpackaged app also turns it on for
 * `SV_DISK_FOR_TESTS=1` (electron/main/disk/disk-switch.ts), which a packaged one never reads.
 */

const FIXTURES = path.join(__dirname, '..', 'fixtures', 'viewer');

let home: string;

test.use({ appEnv: { SV_DISK_FOR_TESTS: '1' } });

test.beforeAll(() => {
    resetUserData();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-disk-home-'));
    fs.copyFileSync(path.join(FIXTURES, 'landscape-16x9.webm'), path.join(home, 'clip.webm'));
    fs.mkdirSync(path.join(home, 'docs'));
    // A dot-folder is hidden, as every file manager hides one, until Show hidden items is on.
    fs.mkdirSync(path.join(home, '.cache'));
    fs.writeFileSync(path.join(home, 'docs', 'notes.txt'), 'hello from this computer');
    // Windows writes these into folders on its own; the views hide them as Explorer does.
    fs.writeFileSync(path.join(home, 'desktop.ini'), '[.ShellClassInfo]');
    fs.writeFileSync(path.join(home, 'bundle.zip'), makeZip([
        { name: 'docs/readme.txt', content: 'hello from inside the zip '.repeat(40), deflate: true },
        { name: 'top.txt', content: 'top level' },
    ]));
});

test.afterAll(() => {
    fs.rmSync(home, { recursive: true, force: true });
    resetUserData();
});

async function useTempHome(electronApp: ElectronApplication): Promise<void> {
    await electronApp.evaluate(({ app }, dir) => app.setPath('home', dir), home);
}

/** What one Range fetch of a viewer token for `relPath` under Home answers, read from the page. */
function rangeFetch(page: Page, relPath: string, range: string) {
    return page.evaluate(async ({ relPath, range }) => {
        const api = (window as unknown as { electronAPI: { disk: {
            token(rootId: string, relPath: string, lifetime: 'fetch' | 'viewer'): Promise<string>;
        } } }).electronAPI;
        const url = await api.disk.token('home', relPath, 'viewer');
        const response = await fetch(url, { headers: { Range: range } });
        return {
            url,
            status: response.status,
            contentRange: response.headers.get('Content-Range'),
            contentLength: response.headers.get('Content-Length'),
            acceptRanges: response.headers.get('Accept-Ranges'),
            bytes: (await response.arrayBuffer()).byteLength,
        };
    }, { relPath, range });
}

test('a video\'s Range request through svfile: is answered 206 with the range it asked for',
    async ({ electronApp, appPage }) => {
        await useTempHome(electronApp);
        const size = fs.statSync(path.join(home, 'clip.webm')).size;

        const answer = await rangeFetch(appPage, 'clip.webm', 'bytes=100-199');
        expect(answer.url, 'a token, never a path').toMatch(/^svfile:\/\/r\/[A-Za-z0-9_-]{22,}$/);
        expect(answer.status).toBe(206);
        // Read across origins from the file:// page: the handler exposes these three.
        expect.soft(answer.contentRange).toBe(`bytes 100-199/${size}`);
        expect.soft(answer.contentLength).toBe('100');
        expect.soft(answer.acceptRanges).toBe('bytes');
        expect.soft(answer.bytes).toBe(100);

        const tail = await rangeFetch(appPage, 'clip.webm', `bytes=${size - 10}-`);
        expect.soft(tail.status).toBe(206);
        expect.soft(tail.contentRange).toBe(`bytes ${size - 10}-${size - 1}/${size}`);
        expect.soft(tail.bytes).toBe(10);
    });

test('This PC lists Home, with the LOCAL_DISK flag on as every build has it', async ({ electronApp, appPage }) => {
    await useTempHome(electronApp);
    await appPage.reload();

    // A fresh profile has This PC alone: the first screen leads with it, and never says there is nothing.
    await expect(appPage.locator(sel.thisPcStart)).toBeVisible({ timeout: 20_000 });
    await expect(appPage.locator(sel.thisPcStartAdd)).toBeVisible();
    await expect.soft(appPage.getByText('No connections yet')).toHaveCount(0);
    await expect.soft(appPage.locator(sel.connectionRow)).toHaveCount(0);
    await appPage.locator(sel.thisPcStartOpen).click();
    // Home is the first place, and a connection opens on its first root.

    const view = VIEWS[1];
    await view.activate(appPage);
    await expect(appPage.locator(view.nameCell('clip.webm'))).toBeVisible({ timeout: 20_000 });
    await expect(appPage.locator(view.nameCell('docs'))).toBeVisible();
    await expect.soft(appPage.locator(view.nameCell('desktop.ini'))).toHaveCount(0);
    // Writable: the rows are stamped FULL, so the write controls are offered.
    await expect.soft(appPage.locator(`${sel.feActionCreateFolder} button`)).toBeEnabled();

    // A folder opens with a listing from the disk process.
    await appPage.locator(view.nameCell('docs')).dblclick();
    await expect(appPage.locator(view.nameCell('notes.txt'))).toBeVisible({ timeout: 20_000 });
});

test('a dot-folder is hidden until Show hidden items, which the app remembers', async ({ electronApp, appPage }) => {
    await useTempHome(electronApp);
    await appPage.reload();
    await openHome(appPage);
    const view = VIEWS[1];
    await expect(appPage.locator(view.nameCell('docs'))).toBeVisible({ timeout: 20_000 });
    await expect(appPage.locator(view.nameCell('.cache'))).toHaveCount(0);

    await setShowHiddenItems(appPage, true);
    await expect(appPage.locator(view.nameCell('.cache'))).toBeVisible({ timeout: 20_000 });
    // desktop.ini stays out: Windows' own file, never one the user made.
    await expect.soft(appPage.locator(view.nameCell('desktop.ini'))).toHaveCount(0);

    await appPage.reload();
    await openHome(appPage);
    await expect(appPage.locator(view.nameCell('.cache'))).toBeVisible({ timeout: 20_000 });

    await setShowHiddenItems(appPage, false);
    await expect(appPage.locator(view.nameCell('.cache'))).toHaveCount(0);
});

// The zip is read in place through one-fetch tokens with a Range (the disk connector's
// `withBytes`), as S3 reads one: what proves main answers the suffix read the listing starts with.
test('a zip on This PC opens as a read-only folder, and an entry in it opens in the editor',
    async ({ electronApp, appPage }) => {
        await useTempHome(electronApp);
        await appPage.reload();
        const before = fs.readdirSync(home).sort();

        await openThisPcFromConnections(appPage);
        const view = VIEWS[1];
        await view.activate(appPage);
        // The workspace reopens the folder an earlier test left open (Home/docs): back to Home.
        await appPage.locator(sel.feBreadcrumb).getByText('Home', { exact: true }).click();
        await appPage.locator(view.nameCell('bundle.zip')).dblclick({ timeout: 20_000 });
        await expect(appPage.locator(view.nameCell('docs'))).toBeVisible({ timeout: 20_000 });
        await expect.soft(appPage.locator(view.nameCell('top.txt'))).toBeVisible();
        await expect.soft(appPage.locator('[data-testid^="breadcrumb-archive-readonly-"]')).toHaveText('Read-only');
        await expect.soft(appPage.locator(sel.feActionUpload)).toHaveCount(0);

        await appPage.locator(view.nameCell('docs')).dblclick();
        await appPage.locator(view.nameCell('readme.txt')).dblclick();
        await expect(appPage.locator('.monaco-editor').first()).toContainText('hello from inside the zip',
            { timeout: 20_000 });

        // Browsing is read-only: nothing was written next to the archive.
        expect(fs.readdirSync(home).sort()).toEqual(before);
    });

/** Back to Home in the pane on screen: the workspace reopens whichever folder a test left open. */
async function openHome(appPage: Page): Promise<void> {
    await openThisPcFromConnections(appPage);
    await VIEWS[1].activate(appPage);
    const crumb = appPage.locator(sel.feBreadcrumb).getByText('Home', { exact: true });
    await expect(crumb).toBeVisible({ timeout: 20_000 });
    await crumb.click();
    await expect(appPage.locator(VIEWS[1].nameCell('clip.webm'))).toBeVisible({ timeout: 20_000 });
    // The rows of the folder the workspace reopened show while Home is listed again over them.
    await expect(appPage.locator(sel.loadingMasks)).toHaveCount(0, { timeout: 20_000 });
}

// Main shows its own folder picker (answered here by stubbing Electron's dialog) and keeps the
// pin; the page is told an id and a name, never the path.
test('a folder pinned from the root list opens as a root of its own, and Unpin takes it away', async ({ electronApp, appPage }) => {
    await useTempHome(electronApp);
    const pinned = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-pinned-'));
    fs.writeFileSync(path.join(pinned, 'pinned-note.txt'), 'from a pinned folder');
    try {
        await electronApp.evaluate(({ dialog }, folder) => {
            dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as typeof dialog.showOpenDialog;
        }, pinned);
        await appPage.reload();
        await openHome(appPage);
        const view = VIEWS[1];

        await appPage.getByTestId('bucket-switch').click();
        await appPage.getByTestId('bucket-switch-list').getByTestId('pin-folder').click();
        await expect(appPage.locator(view.nameCell('pinned-note.txt'))).toBeVisible({ timeout: 20_000 });
        const name = path.basename(pinned);
        await expect.soft(appPage.locator(sel.feBreadcrumb)).toContainText(name);

        // Listed after the drives with its pin, and kept by main across a reload.
        await appPage.reload();
        await expect(appPage.locator(view.nameCell('pinned-note.txt'))).toBeVisible({ timeout: 20_000 });
        // Named by its folder even when the pane is restored before the roots are listed.
        await expect.soft(appPage.locator(sel.feBreadcrumb)).toContainText(name);
        await expect.soft(appPage.locator(sel.feBreadcrumb)).not.toContainText('Pinned folder');
        await appPage.getByTestId('bucket-switch').click();
        const list = appPage.getByTestId('bucket-switch-list');
        const row = list.getByRole('option').filter({ hasText: name });
        await expect(row.getByTestId('bucket-pin-icon')).toBeVisible();
        await expect.soft(list.getByRole('option').last()).toContainText(name);

        await row.getByTestId('bucket-unpin').click();
        await expect(list.getByRole('option').filter({ hasText: name })).toHaveCount(0);
        await expect(appPage.locator(sel.feBreadcrumb)).not.toContainText(name);
        // The folder itself stays.
        expect(fs.existsSync(path.join(pinned, 'pinned-note.txt'))).toBe(true);
    } finally {
        fs.rmSync(pinned, { recursive: true, force: true });
    }
});

// Main watches the folder the pane shows (not what lies below it) and tells the page once the
// burst is over, so the pane re-lists with no refresh asked for.
test('a file made in the folder on screen by another program shows up on its own', async ({ electronApp, appPage }) => {
    await useTempHome(electronApp);
    await appPage.reload();
    await openHome(appPage);
    const view = VIEWS[1];
    await expect(appPage.locator(view.nameCell('clip.webm'))).toBeVisible({ timeout: 20_000 });

    const made = path.join(home, 'made-outside.txt');
    fs.writeFileSync(made, 'written by another program');
    try {
        await expect(appPage.locator(view.nameCell('made-outside.txt'))).toBeVisible({ timeout: 10_000 });
        fs.rmSync(made);
        await expect(appPage.locator(view.nameCell('made-outside.txt'))).toHaveCount(0, { timeout: 10_000 });
    } finally {
        fs.rmSync(made, { force: true });
    }
});

// As File Explorer's navigation pane lists Home and the drives side by side, the folder tree lists
// This PC's other roots beside the open one; one picked there opens in its place. A pin is a root
// on every runner; electron-disk-windows.spec.ts opens a drive.
test('the folder tree lists This PC\'s other roots beside the open one, and one picked there opens', async ({ electronApp, appPage }) => {
    await useTempHome(electronApp);
    const pinned = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-place-'));
    fs.writeFileSync(path.join(pinned, 'place-note.txt'), 'from a place');
    try {
        await electronApp.evaluate(({ dialog }, folder) => {
            dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as typeof dialog.showOpenDialog;
        }, pinned);
        await appPage.reload();
        await openHome(appPage);
        const view = VIEWS[1];
        await view.activate(appPage);
        const tree = appPage.getByTestId('folder-tree');
        await appPage.getByTestId('bucket-switch').click();
        await appPage.getByTestId('bucket-switch-list').getByTestId('pin-folder').click();
        await expect(appPage.locator(view.nameCell('place-note.txt'))).toBeVisible({ timeout: 20_000 });

        // The pin is open; Home is a place beside it, first, as This PC lists its roots.
        const home = tree.getByTestId('folder-place-home');
        await expect(home).toHaveText('Home');
        await expect.soft(tree.locator('[data-testid^="folder-place-"]').first()).toHaveText('Home');

        await home.click();
        await expect(appPage.locator(view.nameCell('docs'))).toBeVisible({ timeout: 20_000 });
        await expect.soft(appPage.locator(sel.feBreadcrumb)).toContainText('Home');
        // The pin is a place now, and Home the open root with its folders under it.
        await expect(tree.locator('[data-testid^="folder-place-pin-"]')).toHaveText(path.basename(pinned));
        await expect(tree.getByTestId('folder-node-docs')).toBeVisible();

        await appPage.getByTestId('bucket-switch').click();
        const row = appPage.getByTestId('bucket-switch-list').getByRole('option').filter({ hasText: path.basename(pinned) });
        await row.getByTestId('bucket-unpin').click();
        await expect(tree.locator('[data-testid^="folder-place-pin-"]')).toHaveCount(0);
    } finally {
        fs.rmSync(pinned, { recursive: true, force: true });
    }
});

// A This PC row is dragged by the OS (Electron's startDrag, stubbed here to record what it was
// given), so Explorer can take it. The page names the rows by id; main finds the paths.
test('a row dragged out of This PC is handed to the OS on the paths main finds, with no drag of the page\'s own', async ({ electronApp, appPage }) => {
    await useTempHome(electronApp);
    await electronApp.evaluate(({ webContents }) => {
        const contents = webContents.getAllWebContents()[0];
        const record = globalThis as unknown as { svDragged?: unknown[]; svStartDrag?: unknown };
        const prototype = Object.getPrototypeOf(contents);
        record.svDragged = [];
        record.svStartDrag = prototype.startDrag;
        prototype.startDrag = function (item: { file: string; files?: string[] }) {
            record.svDragged!.push({ file: item.file, files: item.files });
        };
    });
    try {
        await appPage.reload();
        await openHome(appPage);
        const view = VIEWS[1];
        const row = appPage.locator(view.nameCell('clip.webm')).locator('xpath=ancestor::*[@draggable][1]');

        const pageDrag = await row.evaluate(element => {
            const dataTransfer = new DataTransfer();
            const event = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer });
            element.dispatchEvent(event);
            return { cancelled: event.defaultPrevented, types: [...dataTransfer.types] };
        });
        expect(pageDrag.cancelled, 'the page\'s own drag is cancelled').toBe(true);
        expect(pageDrag.types, 'and carries nothing').toEqual([]);

        await expect.poll(() => electronApp.evaluate(() => (globalThis as unknown as { svDragged: unknown[] }).svDragged))
            .toEqual([{ file: path.join(home, 'clip.webm'), files: [path.join(home, 'clip.webm')] }]);
    } finally {
        await electronApp.evaluate(({ webContents }) => {
            const record = globalThis as unknown as { svStartDrag?: unknown };
            Object.getPrototypeOf(webContents.getAllWebContents()[0]).startDrag = record.svStartDrag;
        });
    }
});
