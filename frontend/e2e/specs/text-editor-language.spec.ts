import { PutObjectCommand } from '@aws-sdk/client-s3';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/extension';
import { clearBucket } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { expectDiffInWorker, watchMonacoWorkers } from '../helpers/monaco-workers';

/**
 * The editor's language comes from the type table, case-insensitively and by whole name, and
 * reaches Monaco's model. Only the real editor proves the last step: the unit specs fake
 * Monaco. Highlighting is read off the rendered tokens, which share one class in plain text.
 */
test.describe('Text editor language and layout (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'UPPERCASE-CONFIG.JSON',
            Body: '{\n    "name": "demo",\n    "count": 3,\n    "enabled": true\n}\n',
        }));
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'Dockerfile',
            Body: 'FROM node:22\nWORKDIR /app\nCOPY . .\nRUN npm ci\nCMD ["node", "index.js"]\n',
        }));
    });

    async function modelLanguage(page: Page): Promise<string> {
        return page.evaluate(() => {
            const monaco = (window as unknown as {
                monaco: { editor: { getModels(): Array<{ getLanguageId(): string }> } };
            }).monaco;
            const models = monaco.editor.getModels();
            return models[models.length - 1].getLanguageId();
        });
    }

    async function tokenClasses(page: Page): Promise<number> {
        return page.locator('.monaco-editor .view-lines span[class^="mtk"]').evaluateAll(spans =>
            new Set(spans.map(span => span.className)).size);
    }

    test('highlights an uppercase .JSON and a Dockerfile, and fits a phone', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView();
        const editor = extensionPage.locator('.monaco-editor').first();

        await extensionPage.locator(sel.feRow('UPPERCASE-CONFIG.JSON')).dblclick();
        await expect(editor).toContainText('"enabled"', { timeout: 20_000 });
        expect.soft(await modelLanguage(extensionPage)).toBe('json');
        await expect.poll(() => tokenClasses(extensionPage)).toBeGreaterThan(1);
        await expect.soft(extensionPage.getByTestId('editor-format')).toBeVisible();
        await extensionPage.keyboard.press('Escape');
        await expect(extensionPage.getByTestId('viewer-shell')).toBeHidden();

        await extensionPage.locator(sel.feRow('Dockerfile')).dblclick();
        await expect(editor).toContainText('WORKDIR', { timeout: 20_000 });
        expect.soft(await modelLanguage(extensionPage)).toBe('dockerfile');
        await expect.poll(() => tokenClasses(extensionPage)).toBeGreaterThan(1);
        // Monaco has no Dockerfile formatter, so none is offered.
        await expect.soft(extensionPage.getByTestId('editor-format')).toHaveCount(0);

        await extensionPage.setViewportSize({ width: 390, height: 844 });
        await expect(async () => {
            const box = await editor.boundingBox();
            expect(box).not.toBeNull();
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.y).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(390);
            expect(box.y + box.height).toBeLessThanOrEqual(844);
            expect(box.height).toBeGreaterThan(100);
        }).toPass({ timeout: 10_000 });
        await expect.soft(extensionPage.getByTestId('editor-toolbar')).toBeInViewport();
    });

    // Under the extension's CSP Monaco could not start its blob: editor worker and ran the diff
    // on the page (R0's finding); it now starts the worker from a file of the extension's own.
    test('runs Monaco\'s diff in a worker, not on the page', async ({ extensionPage, openSeededExplorerView }) => {
        const watch = watchMonacoWorkers(extensionPage);
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('UPPERCASE-CONFIG.JSON')).dblclick();
        await expect(extensionPage.locator('.monaco-editor').first()).toContainText('"enabled"', { timeout: 20_000 });

        await expectDiffInWorker(extensionPage, watch);
    });
});
