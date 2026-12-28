import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { test, expect } from '../fixtures/extension';
import { clearBucket } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';

const README = [
    '# Stream Vessel',
    '',
    'See [usage](#usage).',
    '',
    '![badge](https://images.example.invalid/badge.svg)',
    '',
    // An address the sanitizer keeps outside src, and a file trying to cover the app.
    '<table background="https://images.example.invalid/bg.png"><tr><td>cell</td></tr></table>',
    '',
    '<div class="fixed top-0 left-0 w-screen h-screen">Session expired</div>',
    '',
    '```js',
    'const answer = 42;',
    '```',
    '',
    '## Usage',
    '',
    '- [x] read',
    '',
    '![Diagram](docs/diagram.png)',
    '',
    'Read the [guide](docs/guide.md#install).',
    '',
].join('\n');

/** A 1×1 PNG, enough for an `<img>` to decode. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/**
 * The Markdown preview in the real extension build: its CSP, the render worker, and Monaco loaded
 * hidden under the preview. The unit specs fake all three.
 */
test.describe('Markdown preview (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
        await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'README.md', Body: README }));
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'docs/diagram.png', Body: PNG, ContentType: 'image/png',
        }));
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'docs/guide.md', Body: '# The guide\n\n![Back up](../docs/diagram.png)\n',
        }));
    });

    test('opens in Preview, edits in Source, and shows the saved edit in Preview', async ({ extensionPage, s3, openSeededExplorerView }) => {
        const remote: string[] = [];
        extensionPage.on('request', request => {
            if (request.url().includes('images.example.invalid')) {
                remote.push(request.url());
            }
        });
        await openSeededExplorerView();

        await extensionPage.locator(sel.feRow('README.md')).dblclick();
        const preview = extensionPage.getByTestId('markdown-preview');
        await expect(preview.locator('h1')).toHaveText('Stream Vessel', { timeout: 20_000 });
        await expect.soft(preview.locator('#md-usage')).toHaveText('Usage');
        await expect.soft(preview.locator('.md-task')).toHaveText('☑');
        // The hidden Monaco colours the code block.
        await expect.soft(preview.locator('code.md-colorized span[class^="mtk"]').first()).toBeVisible({ timeout: 10_000 });
        // The remote badge and the table background are held back and never requested.
        await expect.soft(preview.locator('img[alt="badge"]')).toHaveCount(0);
        await expect.soft(preview.locator('.md-blocked-image')).toHaveText('badge');
        await expect.soft(extensionPage.getByTestId('markdown-images-bar')).toContainText('1 image from the web was');
        expect.soft(remote).toEqual([]);
        // The file's classes are removed and its content stays inside the preview.
        const box = await preview.locator('div', { hasText: 'Session expired' }).boundingBox();
        const area = await preview.boundingBox();
        expect.soft(box.width).toBeLessThanOrEqual(area.width);
        expect.soft(box.y).toBeGreaterThanOrEqual(area.y);
        await expect.soft(extensionPage.locator('.monaco-editor')).toBeHidden();

        await extensionPage.getByTestId('editor-allow-edit').click();
        await expect(extensionPage.getByTestId('editor-mode-source')).toHaveAttribute('aria-pressed', 'true');
        const editor = extensionPage.locator('.monaco-editor').first();
        await expect(editor).toBeVisible();
        await editor.click();
        await extensionPage.keyboard.press('Control+End');
        await extensionPage.keyboard.type('\n## Added here\n');
        await extensionPage.getByTestId('editor-mode-preview').click();
        await expect(preview.locator('h2', { hasText: 'Added here' })).toBeVisible();

        // Ctrl+S saves from Preview, where Monaco is hidden.
        await extensionPage.keyboard.press('Control+s');
        await expect(extensionPage.getByTestId('editor-saved')).toBeVisible({ timeout: 20_000 });
        const stored = await s3.send(new GetObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'README.md' }));
        expect(await stored.Body.transformToString()).toContain('## Added here');
    });

    test('reads relative images from the same storage, and follows a link to another file and Back', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('README.md')).dblclick();
        const preview = extensionPage.getByTestId('markdown-preview');

        const diagram = preview.locator('img[alt="Diagram"]');
        await expect(diagram).toBeVisible({ timeout: 20_000 });
        await expect.poll(() => diagram.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);

        await preview.getByRole('link', { name: 'guide' }).click();
        await expect(extensionPage.getByTestId('viewer-name')).toHaveText('guide.md');
        await expect(preview.locator('h1')).toHaveText('The guide', { timeout: 20_000 });
        await expect.poll(() => preview.locator('img[alt="Back up"]').evaluate((img: HTMLImageElement) => img.naturalWidth),
            { timeout: 20_000 }).toBe(1);

        await extensionPage.getByTestId('viewer-back').click();
        await expect(extensionPage.getByTestId('viewer-name')).toHaveText('README.md');
        await expect(preview.locator('h1')).toHaveText('Stream Vessel', { timeout: 20_000 });
    });

    test('renders a large file in the worker, and shows a pathological one as source without freezing the tab', async ({ extensionPage, s3, openSeededExplorerView }) => {
        // Over the 8 KB in-page limit, so only the worker can render it.
        const large = Array.from({ length: 400 }, (_, i) => `Paragraph ${i} of a long README, with *some* text.`).join('\n\n');
        await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'large.md', Body: `# Large\n\n${large}\n` }));
        // Quadratic in marked 18 (about 25 s), past the worker's time limit. marked 18 renders
        // the old `*a ` case in milliseconds; re-check this input on a marked bump.
        await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'slow.md', Body: 'a&*'.repeat(16000) }));
        await openSeededExplorerView();

        await extensionPage.locator(sel.feRow('large.md')).dblclick();
        const preview = extensionPage.getByTestId('markdown-preview');
        await expect(preview.locator('h1')).toHaveText('Large', { timeout: 20_000 });
        await expect(preview.locator('p').last()).toContainText('Paragraph 399');
        await extensionPage.keyboard.press('Escape');
        await expect(extensionPage.getByTestId('viewer-shell')).toBeHidden();

        await extensionPage.locator(sel.feRow('slow.md')).dblclick();
        await expect(extensionPage.getByTestId('editor-preview-failed')).toContainText('took too long', { timeout: 20_000 });
        await expect(extensionPage.locator('.monaco-editor').first()).toBeVisible();
        // The page stays responsive: the next frame is drawn promptly.
        const frame = await extensionPage.evaluate(() => new Promise<number>(resolve => {
            const started = performance.now();
            requestAnimationFrame(() => resolve(performance.now() - started));
        }));
        expect(frame).toBeLessThan(1000);
    });

    test('a file opened from a link saves only over the version it read', async ({ extensionPage, s3, openSeededExplorerView }) => {
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('README.md')).dblclick();
        const preview = extensionPage.getByTestId('markdown-preview');
        await preview.getByRole('link', { name: 'guide' }).click();
        await expect(preview.locator('h1')).toHaveText('The guide', { timeout: 20_000 });
        await expect.soft(extensionPage.getByTestId('viewer-chip-size')).toBeVisible();

        // Someone else changes the file while it is open here.
        await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'docs/guide.md', Body: '# Theirs\n' }));

        await extensionPage.getByTestId('editor-allow-edit').click();
        const editor = extensionPage.locator('.monaco-editor').first();
        await editor.click();
        await extensionPage.keyboard.press('Control+End');
        await extensionPage.keyboard.type('\nMine\n');
        await extensionPage.getByTestId('editor-save').click();
        await expect(extensionPage.getByTestId('editor-conflict')).toBeVisible({ timeout: 20_000 });
        const stored = await s3.send(new GetObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'docs/guide.md' }));
        expect(await stored.Body.transformToString()).toBe('# Theirs\n');
    });

    // A link is looked up on its own (one HEAD, then one listing of `<key>/` when no object
    // answers), never by paging its folder: the answers MiniStack gives a missing key are what
    // tell a folder from nothing here.
    test('looks a linked file up on its own, and says when a link names a folder or nothing', async ({ extensionPage, s3, openSeededExplorerView }) => {
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'links.md',
            Body: '# Links\n\n[the docs](docs)\n\n[gone](docs/missing.md)\n\n[guide](docs/guide.md)\n',
        }));
        const heads: string[] = [];
        extensionPage.on('request', request => {
            if (request.method() === 'HEAD') { heads.push(new URL(request.url()).pathname); }
        });
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('links.md')).dblclick();
        const preview = extensionPage.getByTestId('markdown-preview');
        await expect(preview.locator('h1')).toHaveText('Links', { timeout: 20_000 });
        const toasts = extensionPage.locator('.p-toast-message-text');

        await preview.getByRole('link', { name: 'gone' }).click();
        await expect(toasts.filter({ hasText: "missing.md wasn't found" })).toBeVisible({ timeout: 20_000 });
        await preview.getByRole('link', { name: 'the docs' }).click();
        await expect(toasts.filter({ hasText: 'docs is a folder' })).toBeVisible({ timeout: 20_000 });
        await expect(extensionPage.getByTestId('viewer-name')).toHaveText('links.md');

        await preview.getByRole('link', { name: 'guide' }).click();
        await expect(extensionPage.getByTestId('viewer-name')).toHaveText('guide.md');
        await expect(preview.locator('h1')).toHaveText('The guide', { timeout: 20_000 });
        expect(heads.some(path => path.endsWith('/docs/guide.md'))).toBeTruthy();
    });
});
