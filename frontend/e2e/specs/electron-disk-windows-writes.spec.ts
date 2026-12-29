import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { sel, rowByName } from '../helpers/selectors';
import { menuItem, openExplorerView, openFileRowKebab, openFolderNodeKebab, sendHeldDelete } from '../helpers/explorer';
import { BinVolume, binnedSizes, makeCappedVolume, makeFolderMountedVolume, removeCappedVolume } from '../helpers/recycle-bin-volume';

/**
 * This PC's deletes and walks on Windows, the platform it ships for (build-windows, disk only). The
 * Recycle Bin here is the real one: `shell.trashItem` is not answered for the test. Home is a
 * folder on a small NTFS volume whose bin holds at most 1 MB (`recycle-bin-volume.ts`), so a file
 * over that is one Windows would delete for good while calling it trashed (spike 2). Only the
 * native dialog is answered, with Keep.
 */

const MB = 1024 * 1024;

let volume: BinVolume;
let home: string;

test.use({ appEnv: { SV_DISK_FOR_TESTS: '1' } });
// eslint-disable-next-line playwright/no-skipped-test -- the platform This PC ships for; build-windows runs it
test.skip(process.platform !== 'win32', 'Windows only: build-windows runs it.');
// diskpart and a fresh volume take a while on a runner.
test.setTimeout(180_000);

test.beforeAll(() => {
    resetUserData();
    volume = makeCappedVolume('M', 1);
    // A fresh folder per worker: a retry finds the volume of the first try still attached.
    home = fs.mkdtempSync(path.join(volume.root, 'svhome-'));
});

test.afterAll(() => {
    removeCappedVolume(volume);
    resetUserData();
});

async function openThisPc(electronApp: ElectronApplication, page: Page, at = home): Promise<void> {
    await electronApp.evaluate(({ app }, dir) => app.setPath('home', dir), at);
    await page.reload();
    await expect(page.locator(rowByName('This PC'))).toBeVisible({ timeout: 20_000 });
    await page.locator(`${rowByName('This PC')} ${sel.connectionRowOpen}`).click();
    await openExplorerView(page);
}

/** The native dialog answers Keep, and says what it was asked. */
async function dialogKeeps(electronApp: ElectronApplication): Promise<void> {
    await electronApp.evaluate(({ dialog }) => {
        const seen = globalThis as unknown as { asked: string[] };
        seen.asked = [];
        (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async (...args: unknown[]) => {
            const options = (args.length > 1 ? args[1] : args[0]) as { title: string; message: string; detail: string };
            seen.asked.push(`${options.title}\n${options.message}\n${options.detail}`);
            return { response: 1, checkboxChecked: false };
        };
    });
}

const asked = (electronApp: ElectronApplication) =>
    electronApp.evaluate(() => (globalThis as unknown as { asked: string[] }).asked);

test('a file the bin can take goes to the Recycle Bin; one too big for it is kept, after asking', async ({ electronApp, appPage }) => {
    fs.writeFileSync(path.join(home, 'small.txt'), 'twelve bytes');
    fs.writeFileSync(path.join(home, 'big.bin'), Buffer.alloc(4 * MB));
    await openThisPc(electronApp, appPage);
    await dialogKeeps(electronApp);

    await openFileRowKebab(appPage, 'small.txt');
    await menuItem(appPage, 'Move to Recycle Bin').click();
    await sendHeldDelete(appPage);
    await expect.poll(() => fs.existsSync(path.join(home, 'small.txt')), { timeout: 20_000 }).toBe(false);
    expect(binnedSizes(volume.root), 'in the Recycle Bin, not deleted for good').toContain(12);

    // Checked before Undo is offered: a file the bin will not take is never shown as moved there.
    await openFileRowKebab(appPage, 'big.bin');
    await menuItem(appPage, 'Move to Recycle Bin').click();
    await expect.poll(async () => (await asked(electronApp)).length, { timeout: 20_000 }).toBe(1);
    expect((await asked(electronApp))[0]).toContain('big.bin');
    await expect(appPage.locator(sel.undoDismiss)).toHaveCount(0);
    await expect(appPage.locator('.p-toast-message-info').filter({ hasText: 'Kept big.bin. Too big for the Recycle Bin' }))
        .toBeVisible({ timeout: 10_000 });
    // Kept: Windows was never handed it, which would have deleted it for good.
    expect(fs.statSync(path.join(home, 'big.bin')).size).toBe(4 * MB);
    expect(binnedSizes(volume.root)).not.toContain(4 * MB);
});

test('a copy of a folder holding a junction back to itself ends, and does not follow it', async ({ electronApp, appPage }) => {
    fs.mkdirSync(path.join(home, 'tree'));
    fs.writeFileSync(path.join(home, 'tree', 'a.txt'), 'a');
    execFileSync('cmd.exe', ['/c', 'mklink', '/J', path.join(home, 'tree', 'loop'), path.join(home, 'tree')], { stdio: 'pipe' });
    fs.mkdirSync(path.join(home, 'out'));
    await openThisPc(electronApp, appPage);

    await openFolderNodeKebab(appPage, 'tree');
    await menuItem(appPage, 'Copy').click();
    await openFolderNodeKebab(appPage, 'out');
    await menuItem(appPage, 'Paste').click();

    await expect.poll(() => fs.existsSync(path.join(home, 'out', 'tree', 'a.txt')), { timeout: 30_000 }).toBe(true);
    // Settled, and the junction's own entry was passed by, so nothing under it was copied.
    const title = appPage.locator(`.p-dialog:has(${sel.transferProgressStrip}) .p-dialog-title`);
    await expect(title).toHaveText(/^Copied/, { timeout: 30_000 });
    expect(fs.readdirSync(path.join(home, 'out', 'tree'))).toEqual(['a.txt']);
});

/**
 * A volume mounted in a folder of Home, not on a drive letter: the bin check reads the bin of the
 * path's drive, which is not the one a file under the mount point goes to, so it refuses everything
 * under one (`throughLink`) and the native dialog asks. The mounted volume's own bin holds 1 MB, so
 * a file trashed there anyway would be deleted for good. Both files here are refused and kept: the
 * one over 16 MB (the bound for an unknown bin) and the small one the drive's bin would take.
 */
test.describe('a volume mounted in a folder', () => {
    let mounted: BinVolume;
    let mountHome: string;

    test.beforeAll(() => {
        // On the runner's own drive, whose bin is large: a check that read it would trash both files.
        mountHome = fs.mkdtempSync(path.join(os.tmpdir(), 'svmount-'));
        mounted = makeFolderMountedVolume(path.join(mountHome, 'mounted'), 1);
    });

    test.afterAll(() => {
        removeCappedVolume(mounted);
    });

    test('a file over 16 MB on it is refused and kept, after asking; so is a small one', async ({ electronApp, appPage }) => {
        const big = path.join(mounted.root, 'over-16mb.bin');
        const small = path.join(mounted.root, 'small.txt');
        fs.writeFileSync(big, Buffer.alloc(17 * MB));
        fs.writeFileSync(small, 'twelve bytes');
        await openThisPc(electronApp, appPage, mountHome);
        await dialogKeeps(electronApp);
        await appPage.locator(sel.feRowName('mounted')).dblclick();
        await expect(appPage.locator(sel.feRow('over-16mb.bin'))).toBeVisible({ timeout: 20_000 });

        await openFileRowKebab(appPage, 'over-16mb.bin');
        await menuItem(appPage, 'Move to Recycle Bin').click();
        await expect.poll(async () => (await asked(electronApp)).length, { timeout: 20_000 }).toBe(1);
        expect((await asked(electronApp))[0]).toContain('over-16mb.bin');
        await expect(appPage.locator(sel.undoDismiss)).toHaveCount(0);
        await expect(appPage.locator('.p-toast-message-info').filter({ hasText: 'Kept over-16mb.bin' }))
            .toBeVisible({ timeout: 10_000 });
        expect(fs.statSync(big).size, 'kept: Windows was never handed it').toBe(17 * MB);

        await openFileRowKebab(appPage, 'small.txt');
        await menuItem(appPage, 'Move to Recycle Bin').click();
        await expect.poll(async () => (await asked(electronApp)).length, { timeout: 20_000 }).toBe(2);
        expect((await asked(electronApp))[1]).toContain('small.txt');
        expect(fs.readFileSync(small, 'utf8')).toBe('twelve bytes');
        expect(binnedSizes(mounted.root), 'nothing reached the mounted volume\'s bin').toEqual([]);
    });
});
