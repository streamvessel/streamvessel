import { test, expect } from '../fixtures/extension';
import { sel, rowByName } from '../helpers/selectors';
import {
    clickSave,
    clickTestConnection,
    createConnection,
    fillConnectionForm,
    openNewConnectionDialog,
    validMinistackValues,
} from '../helpers/connection-dialog';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';

test.describe('Connection CRUD (extension mode, MiniStack backend)', () => {
    test('the Test Connection button lists the default bucket', async ({ extensionPage }) => {
        await openNewConnectionDialog(extensionPage);
        await fillConnectionForm(extensionPage, validMinistackValues());
        await clickTestConnection(extensionPage);

        // Bucket list table is rendered with the default bucket.
        const list = extensionPage.locator(sel.bucketList);
        await expect(list).toBeVisible();
        await expect(list).toContainText(MINISTACK_DEFAULT_BUCKET);

        // Positive indicator on the Test button.
        await expect(extensionPage.locator(sel.testPositiveIcon)).toBeVisible();
    });


    // One lifecycle: create, survive a reload, then rename. Both halves paid for a full
    // createConnection separately before. The reload is the only proof that a
    // dialog-SAVED record round-trips chrome.storage — openSeeded writes storage
    // directly and so proves nothing about the write path.
    test('a saved connection survives a reload and can then be renamed', async ({ extensionPage }) => {
        const original = 'edit-orig';
        const renamed = 'edit-renamed';

        await createConnection(extensionPage, { name: original });

        // chrome.storage.local survives within the same persistent context.
        await extensionPage.reload();
        await expect(extensionPage.locator(rowByName(original))).toBeVisible();

        // Open it for edit, change the name, save.
        await extensionPage.locator(`${rowByName(original)} ${sel.connectionRowEdit}`).click();
        // The dialog reuses the same form; on edit, testConnection runs automatically
        // (s3-local-connection.component.ts ngOnInit). Wait for the positive indicator.
        await expect(extensionPage.locator(sel.testPositiveIcon)).toBeVisible();
        await fillConnectionForm(extensionPage, { name: renamed });
        // Editing form values clears tested state in the component; re-test before save.
        await clickTestConnection(extensionPage);
        await expect(extensionPage.locator(sel.testPositiveIcon)).toBeVisible();
        await clickSave(extensionPage);

        await expect(extensionPage.locator(rowByName(original))).toHaveCount(0);
        await expect(extensionPage.locator(rowByName(renamed))).toBeVisible();
    });


    test('Delete connection removes the row and survives reload', async ({ extensionPage }) => {
        const name = 'to-delete';

        await createConnection(extensionPage, { name });

        await extensionPage.locator(`${rowByName(name)} ${sel.connectionRowDelete}`).click();
        await extensionPage.locator(sel.confirmDialogAccept).click();

        await expect(extensionPage.locator(rowByName(name))).toHaveCount(0);

        await extensionPage.reload();
        await expect(extensionPage.locator(rowByName(name))).toHaveCount(0);
    });
});
