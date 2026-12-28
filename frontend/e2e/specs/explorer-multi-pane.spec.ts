import { type Locator, type Page } from '@playwright/test';
import { test, expect } from '../fixtures/extension';
import { DESKTOP_VIEWPORT, PHONE_VIEWPORT, TABLET_VIEWPORT } from '../fixtures/constants';
import { openExplorerView, pickStorage, reloadAtBareExplorerRoute } from '../helpers/explorer';
import { resetBucketWith } from '../helpers/s3';
import { rowByName, sel } from '../helpers/selectors';
import { makeConnectionSeed } from '../helpers/connection-seed';
import { setExtensionStorage } from '../helpers/extension-storage';

const SEED_KEYS = ['alpha/one.txt', 'alpha/two.txt', 'beta/three.txt', 'root.txt'];

const PANE = 'app-explorer-pane';
const ADD_PANE = '[data-testid="add-pane"]';

const MIN_CHIP_WIDTH = 40;

// A coarse sanity check on the visible symptom only: the pane's focus-scroll cancels
// most of the offset, so this reading alone can survive the bug at a narrow pane.
const MENU_ANCHOR_TOLERANCE_PX = 250;

async function expectIdentityLineOnOneRow(pane: Locator, label: string): Promise<void> {
    const chip = pane.locator(sel.storageChip);
    const line = pane.locator(sel.identityLine);
    await expect(chip).toBeVisible();
    await expect(line).toBeVisible();
    const chipBox = (await chip.boundingBox())!;

    expect.soft(chipBox.width, `${label}: the chip collapsed`).toBeGreaterThan(MIN_CHIP_WIDTH);
    const overflow = await line.evaluate(el => el.scrollWidth - el.clientWidth);
    expect.soft(overflow, `${label}: the identity line overflows its pane`).toBeLessThanOrEqual(1);
}

// The panes keep a 520px minimum each, so a narrow window has to scroll the pane row
// rather than the page. A pane pushed off the right edge is still visible to Playwright.
async function pageOverflowX(page: Page): Promise<number> {
    return page.evaluate(() => {
        const el = document.scrollingElement as HTMLElement;
        return el.scrollWidth - el.clientWidth;
    });
}

test.describe('Several explorer panes', () => {
    test.beforeEach(async ({ s3 }) => {
        await resetBucketWith(s3, SEED_KEYS);
    });

    test('two panes browse independently, focus follows clicks, and closing keeps the other', async ({ extensionPage, context, openSeeded }) => {
        const second = makeConnectionSeed({ connectionId: 'second-conn', connectionName: 'second connection' });
        await setExtensionStorage(context, { [second.storageKey]: second.record });

        await openSeeded();
        await openExplorerView(extensionPage);
        await extensionPage.setViewportSize(DESKTOP_VIEWPORT);

        const panes = extensionPage.locator(PANE);
        await expect(panes).toHaveCount(1);

        await extensionPage.locator(ADD_PANE).click();
        await expect(panes).toHaveCount(2);

        await expect(panes.nth(0).locator(sel.feRow('root.txt'))).toBeVisible();
        await expect(panes.nth(1).locator(sel.feRow('root.txt'))).toBeVisible();

        // add() focuses what it created.
        await expect(panes.nth(1)).toHaveAttribute('aria-current', 'true');
        await expect(panes.nth(0)).not.toHaveAttribute('aria-current', 'true');

        // A second connection in the right-hand pane, still listing.
        await pickStorage(extensionPage, panes.nth(1), { connection: 'second connection', dismiss: true });
        await expect(panes.nth(1).locator(sel.feRow('root.txt'))).toBeVisible();

        // Navigating one pane leaves the other where it was.
        await panes.nth(1).locator(sel.feRowName('alpha')).dblclick();
        await expect(panes.nth(1).locator(sel.feRow('one.txt'))).toBeVisible();
        await expect(panes.nth(0).locator(sel.feRow('root.txt'))).toBeVisible();

        // Clicking the other pane moves focus back — the dropdown interaction above
        // leaves DOM focus inside pane 2, so this is where a focus steal would show.
        await panes.nth(0).locator(sel.feFileList).click();
        await expect(panes.nth(0)).toHaveAttribute('aria-current', 'true');
        await expect(panes.nth(1)).not.toHaveAttribute('aria-current', 'true');

        for (const index of [0, 1]) {
            await expectIdentityLineOnOneRow(panes.nth(index), `pane ${index}`);
        }

        const lineBg = (index: number) => panes.nth(index).locator(sel.identityLine)
            .evaluate(el => getComputedStyle(el).backgroundColor);
        const focusedBg = await lineBg(0);
        expect.soft(focusedBg, 'the focused identity line is untinted').not.toBe('rgba(0, 0, 0, 0)');
        expect.soft(focusedBg, 'both identity lines look the same').not.toBe(await lineBg(1));

        await panes.nth(1).locator('[data-testid="pane-close"]').click();
        await expect(panes).toHaveCount(1);
        await expect(panes.nth(0).locator(sel.feRow('root.txt'))).toBeVisible();
    });

    // Panes are user-owned: a width that "fits" only one does not close the second, and the
    // Explorer view keeps both even at phone width once they are mounted. The width cap can
    // only stop a new pane from being added, never cull an open one.
    test('two panes stay rendered at tablet and phone width', async ({ extensionPage, openSeeded }) => {
        await openSeeded();
        await openExplorerView(extensionPage);
        await extensionPage.setViewportSize(DESKTOP_VIEWPORT);

        const panes = extensionPage.locator(PANE);
        await extensionPage.locator(ADD_PANE).click();
        await expect(panes).toHaveCount(2);

        // Somewhere other than the root, so the pane's own folder is observable.
        await panes.nth(1).locator(sel.feRowName('alpha')).dblclick();
        await expect(panes.nth(1).locator(sel.feRow('one.txt'))).toBeVisible();

        await extensionPage.setViewportSize(TABLET_VIEWPORT);
        await expect(panes).toHaveCount(2);
        await expect.soft(extensionPage.locator('app-file-explorer')).toHaveCount(2);
        await expect.soft(panes.nth(1).locator(sel.feRow('one.txt'))).toBeVisible();
        await expect.poll(() => pageOverflowX(extensionPage), { message: 'tablet' }).toBeLessThanOrEqual(1);

        await extensionPage.setViewportSize(PHONE_VIEWPORT);
        await expect(panes).toHaveCount(2);
        await expect.soft(extensionPage.locator('app-file-explorer')).toHaveCount(2);
        await expect.poll(() => pageOverflowX(extensionPage), { message: 'phone' }).toBeLessThanOrEqual(1);
        for (const index of [0, 1]) {
            await expectIdentityLineOnOneRow(panes.nth(index), `pane ${index} at 390px`);
        }
    });

    test('the item menu opens against the row that raised it', async ({ extensionPage, openSeeded }) => {
        await openSeeded();
        await openExplorerView(extensionPage);
        await extensionPage.setViewportSize(DESKTOP_VIEWPORT);

        const panes = extensionPage.locator(PANE);
        await extensionPage.locator(ADD_PANE).click();
        await expect(panes).toHaveCount(2);

        const second = panes.nth(1);
        const kebab = second.locator(sel.feFolderMenu('root'));
        await expect(second.locator(sel.feFolderNode('root'))).toBeVisible({ timeout: 15_000 });
        await expect(extensionPage.locator('.p-tieredmenu-overlay')).toHaveCount(0);

        await second.locator(sel.feFolderNode('root')).hover();
        await kebab.click();

        const menu = extensionPage.locator('.p-tieredmenu-overlay');
        // The items, not the overlay: PrimeNG appends and aligns a frame after the
        // element is inserted, so measuring on visibility alone races its own layout.
        await expect(extensionPage.locator(sel.menuItems).first()).toBeVisible();

        const menuBox = (await menu.boundingBox())!;
        const kebabBox = (await kebab.boundingBox())!;
        expect.soft(Math.abs(menuBox.x - kebabBox.x), 'the menu is not anchored to the row that opened it')
            .toBeLessThan(MENU_ANCHOR_TOLERANCE_PX);
        // The cause, and the symptom it produced: an overlay laid out past the pane's
        // width stretches it, and the scroll that reveals the overlay drags the listing.
        expect.soft(await second.evaluate(el => el.scrollWidth - el.clientWidth),
            'the pane grew a scrollable overflow around the menu').toBeLessThanOrEqual(1);
        expect.soft(await second.evaluate(el => el.scrollLeft),
            'the pane scrolled sideways to reveal a mispositioned menu').toBe(0);
        // The only reading that pins appendTo: with the pane unpositioned the menu is
        // laid out correctly either way, so nothing observable distinguishes them.
        expect.soft(await menu.evaluate((el, pane) => !!el.closest(pane), PANE),
            'the menu renders inside the pane rather than on the body').toBe(false);
    });

    // The reloads below are the point of these four: only here is the stored shape read
    // back by the code that wrote it.
    test('two panes survive a reload, each with its own folder', async ({ extensionPage, extensionId, openSeeded }) => {
        await openSeeded();
        await openExplorerView(extensionPage);
        await extensionPage.setViewportSize(DESKTOP_VIEWPORT);
        const panes = extensionPage.locator(PANE);

        await extensionPage.locator(ADD_PANE).click();
        await expect(panes).toHaveCount(2);
        await panes.nth(1).locator(sel.feRowName('alpha')).dblclick();
        await expect(panes.nth(1).locator(sel.feRow('one.txt'))).toBeVisible();

        await reloadAtBareExplorerRoute(extensionPage, extensionId);

        await expect(panes).toHaveCount(2);
        await expect(panes.nth(0).locator(sel.feRow('root.txt'))).toBeVisible();
        await expect(panes.nth(1).locator(sel.feRow('one.txt'))).toBeVisible();
    });

    test('two panes survive a tablet-width reload', async ({ extensionPage, extensionId, openSeeded }) => {
        await openSeeded();
        await openExplorerView(extensionPage);
        await extensionPage.setViewportSize(DESKTOP_VIEWPORT);
        const panes = extensionPage.locator(PANE);
        await extensionPage.locator(ADD_PANE).click();
        await expect(panes).toHaveCount(2);
        await panes.nth(1).locator(sel.feRowName('alpha')).dblclick();
        await expect(panes.nth(1).locator(sel.feRow('one.txt'))).toBeVisible();

        // 768 is above the mobile breakpoint, so the reloaded shell keeps the
        // Explorer view, and the cap no longer culls the second pane at this width.
        await extensionPage.setViewportSize(TABLET_VIEWPORT);
        await expect(panes).toHaveCount(2);
        await reloadAtBareExplorerRoute(extensionPage, extensionId);
        await expect(panes).toHaveCount(2);
        await expect(panes.nth(1).locator(sel.feRow('one.txt'))).toBeVisible();
    });

    test('opening a connection replaces a saved workspace', async ({ extensionPage, extensionId, openSeeded }) => {
        const seed = await openSeeded();
        await openExplorerView(extensionPage);
        await extensionPage.setViewportSize(DESKTOP_VIEWPORT);
        const panes = extensionPage.locator(PANE);
        await extensionPage.locator(ADD_PANE).click();
        await expect(panes).toHaveCount(2);

        // The older /s3-explorer/:id form, which redirects onto ?open=.
        await extensionPage.goto(`chrome-extension://${extensionId}/index.html#/s3-explorer/${seed.id}`);
        await extensionPage.reload();

        await expect(panes).toHaveCount(1);
        // Consumed, so a later reload restores the workspace rather than replacing it again.
        await expect(extensionPage).not.toHaveURL(/[?&]open=|s3-explorer\//);
    });

    test('a deleted connection takes its pane out of the saved workspace', async ({ extensionPage, extensionId, context, openSeeded }) => {
        const second = makeConnectionSeed({ connectionId: 'second-conn', connectionName: 'second connection' });
        await setExtensionStorage(context, { [second.storageKey]: second.record });

        await openSeeded();
        await openExplorerView(extensionPage);
        await extensionPage.setViewportSize(DESKTOP_VIEWPORT);
        const panes = extensionPage.locator(PANE);
        await extensionPage.locator(ADD_PANE).click();
        await expect(panes).toHaveCount(2);

        await pickStorage(extensionPage, panes.nth(1), { connection: 'second connection', dismiss: true });
        await expect(panes.nth(1).locator(sel.feRow('root.txt'))).toBeVisible();

        // Booted afresh on the connections page: this covers the stored workspace, not
        // the live pane list ExplorerPanesService keeps across routes.
        await extensionPage.goto(`chrome-extension://${extensionId}/index.html#/`);
        await extensionPage.reload();
        await extensionPage.locator(`${rowByName('second connection')} ${sel.connectionRowDelete}`).click();
        await extensionPage.locator(sel.confirmDialogAccept).click();
        await expect(extensionPage.locator(rowByName('second connection'))).toHaveCount(0);

        await reloadAtBareExplorerRoute(extensionPage, extensionId);

        await expect(panes).toHaveCount(1);
        await expect(panes.nth(0).locator(sel.feRow('root.txt'))).toBeVisible();
    });
});
