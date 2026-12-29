import { MOCK_CONNECTION, test, expect } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';

test.use({ explorerView: 'explorer' });

test('picking the bucket already open closes the dialog, by mouse and by keyboard', async ({ page, mockBackend }) => {
    const c = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'picker' });
    mockBackend.setBuckets(c.connectionId!, ['one', 'two']);
    for (const bucket of ['one', 'two']) {
        mockBackend.seedBucketKeys(c.connectionId!, bucket, [`in-${bucket}.txt`]);
    }
    await page.goto(`/s3-explorer/${c.connectionId}`);
    await expect(page.getByTestId('file-list').getByText('in-one.txt')).toBeVisible({ timeout: 15_000 });

    const dialog = page.locator(sel.storagePickerDialog);
    const roots = dialog.locator('p-select').nth(1);
    const open = async () => {
        await page.locator(sel.storageChip).click();
        // The dialog focuses its first field once it is open, and would take the keys from the list.
        await expect(dialog.getByRole('combobox').first()).toBeFocused();
        await roots.click();
        await expect(page.getByRole('option', { name: 'one' })).toHaveAttribute('aria-selected', 'true');
    };

    await open();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('option')).toHaveCount(0);
    await expect(dialog, 'Escape closes only the list').toBeVisible();
    await roots.click();
    await page.getByRole('option', { name: 'one' }).click();
    await expect(dialog).toBeHidden();

    await open();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();

    await open();
    await page.getByRole('option', { name: 'two' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('file-list').getByText('in-two.txt')).toBeVisible();
});
