import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { sel, rowByName } from '../helpers/selectors';
import { menuItem, openExplorerView, openFileRowKebab, openFolderNodeKebab, sendHeldDelete } from '../helpers/explorer';

/**
 * This PC's writes, on its own disk: a move within This PC, Replace through the write preflight,
 * and a delete to the Recycle Bin with the native dialog for what the bin will not take. Home is a
 * temporary folder; the disk is served for `SV_DISK_FOR_TESTS=1`, as in electron-disk.spec.ts.
 *
 * The shell is answered here: `shell.trashItem` records what it was handed (no runner has a
 * Recycle Bin worth testing on Linux; electron-disk-windows.spec.ts uses the real one), and the
 * native dialog answers as the test says, so the permanent delete is seen to wait on it.
 */

let home: string;

test.use({ appEnv: { SV_DISK_FOR_TESTS: '1' } });

test.beforeEach(() => {
    resetUserData();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-disk-writes-'));
});

test.afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
});

test.afterAll(() => resetUserData());

function put(relPath: string, content: string | Buffer = 'x'): void {
    const file = path.join(home, relPath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

/** Opens This PC on Home, in the two-pane view. The flag is on in every build. */
async function openThisPc(electronApp: ElectronApplication, page: Page): Promise<void> {
    await electronApp.evaluate(({ app }, dir) => app.setPath('home', dir), home);
    await page.reload();
    await expect(page.locator(rowByName('This PC'))).toBeVisible({ timeout: 20_000 });
    await page.locator(`${rowByName('This PC')} ${sel.connectionRowOpen}`).click();
    await openExplorerView(page);
}

/** What the shell was asked to trash, and what the next native dialog answers (0: the first button). */
async function answerShell(electronApp: ElectronApplication, dialogAnswer: number): Promise<void> {
    await electronApp.evaluate(({ shell, dialog }, answer) => {
        const seen = globalThis as unknown as { trashed: string[]; asked: string[] };
        seen.trashed = [];
        seen.asked = [];
        shell.trashItem = async (file: string) => {
            // A Trash that refuses (a drive with none): it deletes nothing, and says so.
            if (/[\\/]refused[^\\/]*$/.test(file)) throw new Error('This drive has no Trash.');
            seen.trashed.push(file);
            const fs = process.mainModule!.require('fs') as typeof import('fs');
            fs.rmSync(file, { recursive: true, force: true });
        };
        const ask = async (...args: unknown[]) => {
            const options = (args.length > 1 ? args[1] : args[0]) as { title: string; message: string; detail: string };
            seen.asked.push(`${options.title}\n${options.message}\n${options.detail}`);
            return { response: answer, checkboxChecked: false };
        };
        (dialog as unknown as { showMessageBox: unknown }).showMessageBox = ask;
    }, dialogAnswer);
}

function shellSaw(electronApp: ElectronApplication) {
    return electronApp.evaluate(() => {
        const seen = globalThis as unknown as { trashed: string[]; asked: string[] };
        return { trashed: seen.trashed.map(file => file.split(/[\\/]/).pop()), asked: seen.asked };
    });
}

test('a folder moved within This PC lands whole, empty folders too, and leaves no source folder', async ({ electronApp, appPage }) => {
    put('src/a.txt', 'a');
    put('src/sub/b.txt', 'b');
    fs.mkdirSync(path.join(home, 'src', 'empty'));
    fs.mkdirSync(path.join(home, 'dest'));
    await openThisPc(electronApp, appPage);

    await openFolderNodeKebab(appPage, 'src');
    await menuItem(appPage, 'Cut').click();
    await openFolderNodeKebab(appPage, 'dest');
    await menuItem(appPage, 'Paste').click();

    await expect.poll(() => fs.existsSync(path.join(home, 'src')), { timeout: 20_000 }).toBe(false);
    expect(fs.readFileSync(path.join(home, 'dest', 'src', 'a.txt'), 'utf8')).toBe('a');
    expect(fs.readFileSync(path.join(home, 'dest', 'src', 'sub', 'b.txt'), 'utf8')).toBe('b');
    expect(fs.statSync(path.join(home, 'dest', 'src', 'empty')).isDirectory()).toBe(true);
    // The re-list after the move waited for the folder to go, so it is not drawn again.
    await expect(appPage.locator(sel.feFolderNode('src'))).toHaveCount(0);
});

test('a copy onto a file This PC holds asks first, and Replace overwrites it', async ({ electronApp, appPage }) => {
    put('one/x.txt', 'new');
    put('two/x.txt', 'old');
    await openThisPc(electronApp, appPage);

    await appPage.locator(sel.feFolderNode('one')).click();
    await openFileRowKebab(appPage, 'x.txt');
    await menuItem(appPage, 'Copy').click();
    await openFolderNodeKebab(appPage, 'two');
    await menuItem(appPage, 'Paste').click();

    const dialog = appPage.locator('[data-testid="conflict-dialog"]');
    await expect(dialog).toContainText('x.txt already exists');
    await appPage.locator('[data-testid="conflict-replace"]').click();
    await expect.poll(() => fs.readFileSync(path.join(home, 'two', 'x.txt'), 'utf8'), { timeout: 20_000 }).toBe('new');
    // No temporary file is left beside it.
    expect(fs.readdirSync(path.join(home, 'two'))).toEqual(['x.txt']);
});

test('a delete goes to the Trash; what it will not take is deleted for good only on the dialog\'s yes', async ({ electronApp, appPage }) => {
    put('small.txt', 'small');
    // Off Windows nothing is held back by size; the shell answered here refuses this one.
    put('refused.bin', Buffer.alloc(17 * 1024 * 1024));
    await openThisPc(electronApp, appPage);

    await answerShell(electronApp, 1);
    await openFileRowKebab(appPage, 'small.txt');
    await menuItem(appPage, 'Move to Trash').click();
    await sendHeldDelete(appPage);
    await expect.poll(() => fs.existsSync(path.join(home, 'small.txt')), { timeout: 20_000 }).toBe(false);
    expect((await shellSaw(electronApp)).trashed).toEqual(['small.txt']);

    // The dialog answers Keep: nothing is deleted, and the page says it was kept, not that it failed.
    await openFileRowKebab(appPage, 'refused.bin');
    await menuItem(appPage, 'Move to Trash').click();
    await sendHeldDelete(appPage);
    await expect.poll(async () => (await shellSaw(electronApp)).asked.length, { timeout: 20_000 }).toBe(1);
    const asked = (await shellSaw(electronApp)).asked[0];
    expect(asked).toContain('Delete permanently?');
    expect(asked).toContain('It cannot go to the Trash, so it cannot be restored.');
    await expect(appPage.locator('.p-toast-message-info').filter({ hasText: 'Kept refused.bin. The Trash did not take it.' }))
        .toBeVisible({ timeout: 10_000 });
    expect(fs.existsSync(path.join(home, 'refused.bin'))).toBe(true);
    expect((await shellSaw(electronApp)).trashed).toEqual(['small.txt']);

    // Asked again, the dialog answers Delete permanently: only now is it gone.
    await answerShell(electronApp, 0);
    // Kept, its row came back.
    await openFileRowKebab(appPage, 'refused.bin');
    await menuItem(appPage, 'Move to Trash').click();
    await sendHeldDelete(appPage);
    await expect.poll(() => fs.existsSync(path.join(home, 'refused.bin')), { timeout: 20_000 }).toBe(false);
    expect((await shellSaw(electronApp)).trashed).toEqual([]);
});

test('Delete permanently skips the Trash, and deletes only on the dialog\'s yes', async ({ electronApp, appPage }) => {
    put('gone.txt', 'x');
    await openThisPc(electronApp, appPage);

    await answerShell(electronApp, 1);
    await openFileRowKebab(appPage, 'gone.txt');
    await menuItem(appPage, 'Delete permanently').click();
    await expect.poll(async () => (await shellSaw(electronApp)).asked.length, { timeout: 20_000 }).toBe(1);
    expect((await shellSaw(electronApp)).asked[0]).toContain('It will not go to the Trash, so it cannot be restored.');
    await expect(appPage.locator('.p-toast-message-info').filter({ hasText: 'Kept gone.txt.' })).toBeVisible({ timeout: 10_000 });
    expect(fs.existsSync(path.join(home, 'gone.txt'))).toBe(true);

    // By its key this time, pressed in the menu that shows it.
    await answerShell(electronApp, 0);
    await openFileRowKebab(appPage, 'gone.txt');
    await expect(menuItem(appPage, 'Delete permanently')).toBeVisible();
    await appPage.keyboard.press('Shift+Delete');
    await expect.poll(() => fs.existsSync(path.join(home, 'gone.txt')), { timeout: 20_000 }).toBe(false);
    expect((await shellSaw(electronApp)).trashed).toEqual([]);
});

test('a log on This PC opens in the log viewer', async ({ electronApp, appPage }) => {
    put('app.log', '2026-01-01T10:00:00Z ERROR disk is full\n2026-01-01T10:00:01Z INFO retrying\n');
    await openThisPc(electronApp, appPage);

    await openFileRowKebab(appPage, 'app.log');
    await menuItem(appPage, 'View as log').click();
    await expect(appPage.getByTestId('log-viewer').getByTestId('log-viewer-status')).toContainText(/\b2 rows/, { timeout: 30_000 });
});

test('a file the page holds is written a chunk at a time, and lands only when the last is on disk', async ({ electronApp, appPage }) => {
    await electronApp.evaluate(({ app }, dir) => app.setPath('home', dir), home);
    const size = 20 * 1024 * 1024 + 5;
    const result = await appPage.evaluate(async size => {
        type Disk = { call(id: string, op: string, args: unknown): Promise<unknown> };
        const disk = (window as unknown as { electronAPI: { disk: Disk } }).electronAPI.disk;
        const stream = crypto.randomUUID();
        const written = disk.call(stream, 'writeStream', { rootId: 'home', path: 'held/big.bin', mark: true });
        const chunk = 8 * 1024 * 1024;
        let calls = 0;
        for (let at = 0; at < size; at += chunk) {
            const bytes = new Uint8Array(Math.min(chunk, size - at)).fill(at / chunk + 1);
            await disk.call(crypto.randomUUID(), 'writeChunk', { stream, bytes, end: at + chunk >= size });
            calls++;
        }
        // A chunk no stream of this page is running is refused.
        const stray = await disk.call(crypto.randomUUID(), 'writeChunk', { stream: 'none', bytes: new Uint8Array(1), end: true })
            .then(() => 'taken', (error: Error) => error.message);
        return { calls, written: await written, stray };
    }, size);
    expect(result.calls).toBe(3);
    expect(result.written).toEqual({ size });
    expect(result.stray).toContain('That write has ended.');
    const bytes = fs.readFileSync(path.join(home, 'held', 'big.bin'));
    expect(bytes).toHaveLength(size);
    expect([bytes[0], bytes[8 * 1024 * 1024], bytes[size - 1]]).toEqual([1, 2, 3]);
    expect(fs.readdirSync(path.join(home, 'held'))).toEqual(['big.bin']);
});

test('Rename writes to the disk, and a name Windows cannot keep is refused', async ({ electronApp, appPage }) => {
    put('report.txt', 'r');
    await openThisPc(electronApp, appPage);

    await openFileRowKebab(appPage, 'report.txt');
    await menuItem(appPage, 'Rename').click();
    await appPage.locator(sel.renameInput).fill('CON.txt');
    await appPage.locator(sel.renameSubmit).click();
    // Refused per name, with the rule, by main before the disk process is asked.
    await expect(appPage.getByText('keeps for a device')).toBeVisible({ timeout: 10_000 });
    expect(fs.existsSync(path.join(home, 'report.txt'))).toBe(true);

    await appPage.locator(sel.renameInput).fill('final.txt');
    await appPage.locator(sel.renameSubmit).click();
    await expect.poll(() => fs.existsSync(path.join(home, 'final.txt')), { timeout: 20_000 }).toBe(true);
    expect(fs.existsSync(path.join(home, 'report.txt'))).toBe(false);
});
