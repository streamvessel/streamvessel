import { PutObjectCommand } from '@aws-sdk/client-s3';
import { test, expect } from '../fixtures/extension';
import { clearBucket, listKeys } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';

/**
 * A file nothing here can show opens on the viewer window's no-preview state, never in an
 * editable Monaco, whose Save would write replacement characters back over it. The
 * unknown-name case is the one only a real store proves: it is told apart by a ranged read of
 * its head against MiniStack.
 */
test.describe('Opening a binary file (extension mode, MiniStack backend)', () => {
    // An ELF header and some zeros: binary by its NULs, with no name the type table knows.
    const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01]), Buffer.alloc(64)]);

    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'plan-2026.pptx',
            Body: Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(32)]),
        }));
        await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'tool', Body: elf }));
    });

    test('shows no-preview for a known binary type and for a sniffed one, with Download', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await openSeededExplorerView();
        const state = extensionPage.getByTestId('viewer-state-no-preview');

        await extensionPage.locator(sel.feRow('plan-2026.pptx')).dblclick();
        await expect(state).toBeVisible();
        await expect.soft(extensionPage.getByTestId('viewer-state-reason')).toContainText('Presentation');
        await expect.soft(extensionPage.getByTestId('viewer-state-download')).toBeVisible();
        await expect.soft(extensionPage.locator('.monaco-editor')).toHaveCount(0);
        await extensionPage.keyboard.press('Escape');
        await expect(extensionPage.getByTestId('viewer-shell')).toBeHidden();

        await extensionPage.locator(sel.feRow('tool')).dblclick();
        await expect(state).toBeVisible({ timeout: 20_000 });
        await expect.soft(extensionPage.getByTestId('viewer-state-reason')).toContainText('Binary file');
        await expect.soft(extensionPage.getByTestId('viewer-state-download')).toBeVisible();
        await expect.soft(extensionPage.locator('.monaco-editor')).toHaveCount(0);

        // Open as text shows it, read-only, and never offers to unlock it.
        await extensionPage.getByTestId('viewer-state-open-as-text').click();
        await expect(extensionPage.locator('.monaco-editor').first()).toBeVisible({ timeout: 20_000 });
        await expect.soft(extensionPage.getByTestId('editor-readonly-banner')).toContainText("isn't text");
        await expect.soft(extensionPage.getByRole('button', { name: 'Allow edit' })).toHaveCount(0);
        await expect.soft(extensionPage.getByRole('button', { name: 'Save' })).toHaveCount(0);

        // Nothing was written back.
        expect(await listKeys(s3)).toEqual(['plan-2026.pptx', 'tool']);
    });
});
