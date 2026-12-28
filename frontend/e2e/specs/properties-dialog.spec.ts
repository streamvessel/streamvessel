import { HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { test, expect } from '../fixtures/extension';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { clearBucket } from '../helpers/s3';
import { openFileRowKebab } from '../helpers/explorer';

// A summary first, editors only where S3 can change a field, one Save, and a question
// before unsaved changes are lost. Against MiniStack because a save is a copy onto the object
// itself, which only the real client can show keeps the bytes and writes the metadata.
test('reads, edits and saves an object\'s properties', async ({ extensionPage: page, openSeededExplorerView, s3 }) => {
    await clearBucket(s3);
    await s3.send(new PutObjectCommand({
        Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'report.json', Body: '{"a":1}',
        ContentType: 'application/json', Metadata: { owner: 'ops' },
    }));
    await openSeededExplorerView();

    await openFileRowKebab(page, 'report.json');
    await page.locator('.p-tieredmenu .p-tieredmenu-item-label', { hasText: /^Properties$/ }).click();

    const dialog = page.getByTestId('properties-dialog');
    await expect(dialog.getByTestId('properties-name')).toHaveText('report.json');
    await expect.soft(dialog.getByTestId('properties-path')).toHaveText('report.json');
    await expect.soft(dialog.getByTestId('properties-size')).toHaveText('7 B');
    await expect.soft(dialog.getByTestId('properties-type')).toHaveText('application/json');
    await expect.soft(dialog.getByTestId('properties-row-ETag').locator('input, button')).toHaveCount(0);
    await expect.soft(dialog.getByTestId('properties-save')).toBeDisabled();

    await dialog.getByTestId('properties-add-user').click();
    await dialog.getByTestId('properties-user-name').last().fill('reviewed');
    await dialog.getByTestId('properties-user-value').last().fill('yes');
    await expect(dialog.getByTestId('properties-status')).toHaveText('Unsaved changes');

    // Esc over unsaved changes asks rather than closing.
    await page.keyboard.press('Escape');
    await expect(dialog.getByTestId('properties-discard-prompt')).toBeVisible();
    await dialog.getByTestId('properties-keep-editing').click();

    await dialog.getByTestId('properties-save').click();
    await expect(page.locator('.p-toast-message', { hasText: 'Properties saved' })).toBeVisible();
    await expect(dialog.getByTestId('properties-status')).toHaveText('');

    const head = await s3.send(new HeadObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'report.json' }));
    expect(head.Metadata).toEqual({ owner: 'ops', reviewed: 'yes' });
    expect(head.ContentType).toBe('application/json');
    expect(head.ContentLength).toBe(7);

    await dialog.getByTestId('properties-close').click();
    await expect(dialog).toHaveCount(0);
});
