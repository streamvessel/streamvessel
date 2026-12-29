import { expect, type Page } from '@playwright/test';
import { rowByName, sel } from './selectors';

/**
 * Opens This PC from the Connections page: from its card while it is the only connection (the
 * first screen), from its row once there are others.
 */
export async function openThisPcFromConnections(page: Page): Promise<void> {
    const way = page.locator(`${sel.thisPcStartOpen}, ${rowByName('This PC')} ${sel.connectionRowOpen}`).first();
    await expect(way).toBeVisible({ timeout: 20_000 });
    await way.click();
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
