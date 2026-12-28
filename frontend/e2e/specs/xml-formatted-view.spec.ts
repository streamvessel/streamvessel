import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { test, expect } from '../fixtures/extension';
import { clearBucket } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';

const POM = '<?xml version="1.0"?><project><name>sv</name><deps><dep id="a"/></deps></project>';

/** The XML Formatted view and Format in the real extension build; the unit specs fake Monaco. */
test.describe('XML formatted view (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
        await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'pom.xml', Body: POM }));
    });

    test('opens Formatted, switches to Raw, and Format reindents the file for saving', async ({ extensionPage, s3, openSeededExplorerView }) => {
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('pom.xml')).dblclick();

        const formatted = extensionPage.getByTestId('editor-formatted');
        await expect(formatted.locator('.view-lines')).toContainText('<dep id="a"/>', { timeout: 20_000 });
        await expect(extensionPage.getByTestId('editor-mode-formatted')).toHaveAttribute('aria-pressed', 'true');
        await expect.soft(formatted.locator('.view-line')).not.toHaveCount(1);

        await extensionPage.getByTestId('editor-mode-raw').click();
        await expect(formatted).toBeHidden();
        const raw = extensionPage.locator('ngx-monaco-editor.code-editor').first();
        await expect(raw.locator('.view-line')).toHaveCount(1);

        // Allow edit keeps the read-only Format as a change to save.
        await extensionPage.getByTestId('editor-format').click();
        await expect(raw.locator('.view-line')).not.toHaveCount(1);
        await extensionPage.getByTestId('editor-allow-edit').click();
        await extensionPage.getByTestId('editor-save').click();
        await expect(extensionPage.getByTestId('editor-saved')).toBeVisible({ timeout: 20_000 });
        const stored = await s3.send(new GetObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'pom.xml' }));
        expect(await stored.Body.transformToString()).toContain('\n    <deps>\n        <dep id="a"/>\n    </deps>\n');
    });
});
