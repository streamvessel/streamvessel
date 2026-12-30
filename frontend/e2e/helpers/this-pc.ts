import { expect, type Page } from '@playwright/test';
import { rowByName, sel } from './selectors';

/**
 * Opens This PC from the Connections page, from its card while it is the only connection (the
 * first screen) or from its row once there are others, then a place of its starting view: Home
 * unless another is named (`drive-c`, `documents`).
 */
export async function openThisPcFromConnections(page: Page, rootId = 'home'): Promise<void> {
    await openThisPcStartingView(page);
    await openThisPcPlace(page, rootId);
}

/** A place of This PC's starting view, which opens the explorer on it. */
export async function openThisPcPlace(page: Page, rootId: string): Promise<void> {
    const place = page.locator(`${sel.thisPcHome} ${sel.thisPcPlace}[data-root-id="${rootId}"]`);
    await expect(place).toBeVisible({ timeout: 20_000 });
    await place.click();
}

/** This PC's starting view, its folders and drives, from the Connections page. */
export async function openThisPcStartingView(page: Page): Promise<void> {
    const way = page.locator(`${sel.thisPcStartOpen}, ${rowByName('This PC')} ${sel.connectionRowOpen}`).first();
    // A reload keeps the page it was on: from the explorer, go to Connections first.
    const explorer = page.locator('app-explorer-actions').first();
    const startingView = page.locator(sel.thisPcHome);
    await expect(way.or(explorer).or(startingView).first()).toBeVisible({ timeout: 20_000 });
    if (await startingView.isVisible()) return;
    if (!(await way.isVisible())) await goToConnections(page);
    await expect(way).toBeVisible({ timeout: 20_000 });
    await way.click();
    await expect(page.locator(sel.thisPcHome)).toBeVisible({ timeout: 20_000 });
}

/** To Connections from the top bar where it has room for the link (1024px and wider), else from the menu. */
async function goToConnections(page: Page): Promise<void> {
    const topbarLink = page.getByTestId('topbar-nav-connections');
    if (await topbarLink.isVisible()) {
        await topbarLink.click();
        return;
    }
    await page.getByTestId('topbar-menu-toggle').click();
    await page.locator('.layout-menu').getByRole('link', { name: 'Connections', exact: true }).click();
}

/**
 * Turns This PC's Show hidden items to `on`, from the toolbar's toggle, or from More where the
 * row had no room for it.
 */
export async function setShowHiddenItems(page: Page, on: boolean): Promise<void> {
    const toggle = page.locator(`app-explorer-actions ${sel.feActionShowHidden} button`).first();
    if (await toggle.isVisible()) {
        if ((await toggle.getAttribute('aria-pressed')) !== String(on)) await toggle.click();
        await expect(toggle).toHaveAttribute('aria-pressed', String(on));
        return;
    }
    await page.locator(`${sel.feActionMore} button`).first().click();
    const entry = page.locator(`.sv-more-menu ${sel.feActionShowHidden}`);
    await expect(entry).toBeVisible();
    const wanted = on ? 'Show hidden items' : 'Hide hidden items';
    if ((await entry.textContent())?.includes(wanted)) {
        await entry.click();
    } else {
        await page.keyboard.press('Escape');
    }
}
