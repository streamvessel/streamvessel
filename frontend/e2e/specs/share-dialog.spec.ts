import { Page } from '@playwright/test';
import { test, expect } from '../fixtures/extension';
import { sel } from '../helpers/selectors';
import { resetBucketWith } from '../helpers/s3';
import { awaitTreeTableRows, openRowMenu, selectTreeTableRow } from '../helpers/explorer';
import { dismissToasts } from '../helpers/toast';

async function choose(page: Page, dropdown: string, label: string): Promise<void> {
    // The test id sits on <p-select>, which in PrimeNG 21 is the select itself.
    await page.locator(dropdown).click();
    await page.getByRole('option', { name: label, exact: true }).click();
}

// The connections the suite seeds live on this device, so the Share dialog offers
// pre-signed links there and explains why the other two ways need the account.
test.describe('Share dialog (extension mode, MiniStack backend)', () => {

    test('one file: opens on its pre-signed link, signed for seven days, and Copy puts it on the clipboard',
        async ({ extensionPage, context, openSeeded, s3 }) => {
            await resetBucketWith(s3, ['hello.txt']);
            await openSeeded();
            await awaitTreeTableRows(extensionPage);

            await openRowMenu(extensionPage, 'hello.txt', 'Share…');

            const dialog = extensionPage.locator(sel.shareDialog);
            await expect(dialog).toBeVisible({ timeout: 10_000 });
            // A device connection has no account record to invite to or publish from.
            await expect.soft(dialog.locator('[data-testid="share-method-people"]')).toContainText('People');

            const url = dialog.locator(sel.presignedLinkUrl);
            await expect.poll(async () => await url.inputValue(), { timeout: 10_000 }).toContain('X-Amz-Signature=');
            expect(await url.inputValue()).toContain('X-Amz-Expires=604800');

            await context.grantPermissions(['clipboard-read', 'clipboard-write']);
            await dialog.locator('[data-testid="presigned-link-copy"]').click();
            const clipText = await extensionPage.evaluate(() => navigator.clipboard.readText());
            expect(clipText).toContain('X-Amz-Signature=');

            await dialog.locator('[data-testid="share-method-people"]').click();
            await expect(dialog.locator('[data-testid="share-unavailable"]')).toContainText('saved on this device');
        });

    test('several files: nothing is signed until asked, folders are left out, and Copy as Markdown gives one line each',
        async ({ extensionPage, context, openSeeded, s3 }) => {
            await resetBucketWith(s3, ['a.txt', 'b.txt', 'c.txt', 'myfolder/']);
            await openSeeded();
            await awaitTreeTableRows(extensionPage);

            for (const name of ['a.txt', 'b.txt', 'c.txt', 'myfolder']) {
                await selectTreeTableRow(extensionPage, name);
            }
            await dismissToasts(extensionPage);
            await extensionPage.locator(`${sel.shareSelectedButton} button`).click();

            const panel = extensionPage.locator(sel.bulkShareDialog);
            await expect(panel).toBeVisible({ timeout: 10_000 });
            await expect.soft(panel.locator('[data-testid="bulk-share-skipped"]')).toContainText('1 folder is left out');
            await expect(panel.locator(sel.bulkShareRow)).toHaveCount(0);

            await panel.locator('[data-testid="bulk-share-start"]').click();
            await expect(panel.locator(sel.bulkShareRow)).toHaveCount(3, { timeout: 15_000 });
            await expect(panel.locator('[data-testid="bulk-share-status"]')).toHaveText('3 of 3 links ready');

            await panel.locator('[data-testid="bulk-share-format"]').getByText('Markdown', { exact: true }).click();
            await context.grantPermissions(['clipboard-read', 'clipboard-write']);
            await panel.locator(sel.copyAllLinksButton).click();

            const lines = (await extensionPage.evaluate(() => navigator.clipboard.readText()))
                .split('\n').filter(l => l.trim().length > 0);
            expect(lines).toHaveLength(3);
            for (const line of lines) {
                expect(line.trim()).toMatch(/^- \[.+\]\(https?:\/\/.+X-Amz-Signature=.+\)$/);
            }
        });

    test('several files: a new expiry signs nothing until "Create links again"',
        async ({ extensionPage, openSeeded, s3 }) => {
            await resetBucketWith(s3, ['x.txt', 'y.txt']);
            await openSeeded();
            await awaitTreeTableRows(extensionPage);

            await selectTreeTableRow(extensionPage, 'x.txt');
            await selectTreeTableRow(extensionPage, 'y.txt');
            await dismissToasts(extensionPage);
            await extensionPage.locator(`${sel.shareSelectedButton} button`).click();

            const panel = extensionPage.locator(sel.bulkShareDialog);
            await panel.locator('[data-testid="bulk-share-start"]').click();
            const link = panel.locator(sel.bulkShareRow).first().locator('.link');
            await expect(link).toContainText('X-Amz-Expires=604800', { timeout: 15_000 });

            await choose(extensionPage, '[data-testid="bulk-share-expiry"]', '1 hour');
            await expect(link).toContainText('X-Amz-Expires=604800');
            await panel.locator('[data-testid="bulk-share-again"] button').click();
            await expect(link).toContainText('X-Amz-Expires=3600', { timeout: 15_000 });
        });
});
