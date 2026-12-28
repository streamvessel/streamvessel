import {
    CreateBucketCommand, DeleteObjectCommand, GetObjectCommand, ListObjectVersionsCommand, PutBucketVersioningCommand,
    PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/extension';
import { openFileRowKebab, sendHeldDelete } from '../helpers/explorer';
import { sel } from '../helpers/selectors';

/** A bucket of its own, so no other spec meets a versioned bucket. */
const BUCKET = 'version-history-e2e';
const KEY = 'notes.txt';

/** Versioning on, and nothing left of the file's history from an earlier run. */
async function freshVersionedFile(s3: S3Client): Promise<void> {
    await s3.send(new CreateBucketCommand({ Bucket: BUCKET })).catch(() => undefined);
    await s3.send(new PutBucketVersioningCommand({ Bucket: BUCKET, VersioningConfiguration: { Status: 'Enabled' } }));
    const listed = await s3.send(new ListObjectVersionsCommand({ Bucket: BUCKET }));
    for (const entry of [...(listed.Versions ?? []), ...(listed.DeleteMarkers ?? [])]) {
        await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: entry.Key, VersionId: entry.VersionId }));
    }
}

async function versionsOf(s3: S3Client): Promise<number> {
    const listed = await s3.send(new ListObjectVersionsCommand({ Bucket: BUCKET, Prefix: KEY }));
    return (listed.Versions ?? []).filter(version => version.Key === KEY).length;
}

/** Show deleted, from the toolbar or, where the toolbar is narrow, its More menu. */
async function toggleShowDeleted(page: Page): Promise<void> {
    const button = page.locator('app-explorer-actions [data-testid="action-show-deleted"]').first();
    if (await button.isVisible()) {
        await button.click();
        return;
    }
    await page.locator(sel.feActionMore).first().click();
    await page.locator('.sv-more-menu [data-testid="action-show-deleted"]').click();
}

/**
 * Version history in the extension: the SDK reads
 * the bucket directly, so this is the owner's whole path, listing to restore, against MiniStack
 * 1.6.2, which keeps versions as AWS does.
 */
test.describe('Version history (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await freshVersionedFile(s3);
        for (const text of ['one', 'two', 'three']) {
            await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: KEY, Body: text, ContentType: 'text/plain' }));
        }
    });

    test('three saves show three versions, and restoring the first makes it current as a fourth', async ({ extensionPage: page, openSeededExplorerView, s3 }) => {
        await openSeededExplorerView({ bucketPath: BUCKET });

        await openFileRowKebab(page, KEY);
        await page.getByRole('menuitem', { name: 'Version history' }).click();

        const dialog = page.getByTestId('version-history');
        const rows = dialog.getByTestId('version-row');
        await expect(rows).toHaveCount(3, { timeout: 15_000 });
        await expect.soft(dialog.getByTestId('version-history-status')).toHaveText('VERSIONING ON');
        await expect.soft(rows.first().getByTestId('version-current')).toBeVisible();
        // It opens on the newest version below the current file.
        await expect.soft(rows.nth(1)).toHaveAttribute('aria-selected', 'true');
        await expect.soft(dialog.getByTestId('version-preview')).toContainText('two');

        await rows.last().click();
        await expect(dialog.getByTestId('version-preview')).toContainText('one');
        await dialog.getByTestId('version-history-restore').click();
        await expect(dialog.getByTestId('version-history-confirm')).toContainText('It becomes the current file');
        await dialog.getByTestId('version-history-confirm-restore').click();

        await expect(dialog.getByTestId('version-history-toast')).toContainText('Restored');
        await expect.soft(dialog.getByTestId('version-history-undo')).toBeVisible();
        await expect(rows).toHaveCount(4);
        await expect.soft(rows.first().getByTestId('version-current')).toBeVisible();
        await expect.soft(rows.first()).toContainText('Restored from');

        const current = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: KEY }));
        expect(await current.Body!.transformToString()).toBe('one');
        expect(await versionsOf(s3)).toBe(4);
    });

    test('an older version opens in the viewer read-only, with what it was', async ({ extensionPage: page, openSeededExplorerView }) => {
        await openSeededExplorerView({ bucketPath: BUCKET });

        await openFileRowKebab(page, KEY);
        await page.getByRole('menuitem', { name: 'Version history' }).click();
        const dialog = page.getByTestId('version-history');
        await expect(dialog.getByTestId('version-row')).toHaveCount(3, { timeout: 15_000 });
        await dialog.getByTestId('version-history-open').click();

        const viewer = page.getByTestId('viewer-shell');
        await expect(viewer.getByTestId('viewer-chip-readonly')).toBeVisible({ timeout: 15_000 });
        await expect(viewer.getByTestId('viewer-content')).toContainText('two');
    });
});

/**
 * Deleted files and Delete version, on the same versioned bucket. A delete only adds a delete
 * marker, so Show deleted lists the file again and Restore removes the marker.
 */
test.describe('Deleted files and Delete version (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await freshVersionedFile(s3);
        for (const text of ['one', 'two', 'three']) {
            await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: KEY, Body: text, ContentType: 'text/plain' }));
        }
    });

    test('a deleted file shows under Show deleted, and Restore brings it back as it was', async ({ extensionPage: page, openSeededExplorerView, s3 }) => {
        await openSeededExplorerView({ bucketPath: BUCKET });

        await openFileRowKebab(page, KEY);
        await page.getByRole('menuitem', { name: 'Delete' }).click();
        await expect.soft(page.getByTestId('undo-note')).toHaveText('Deleted files can be restored from Show deleted.');
        await sendHeldDelete(page);
        await expect(page.locator(sel.feRow(KEY))).toHaveCount(0, { timeout: 15_000 });
        await expect.poll(async () => (await s3.send(new ListObjectVersionsCommand({ Bucket: BUCKET, Prefix: KEY })))
            .DeleteMarkers?.length ?? 0).toBe(1);

        await toggleShowDeleted(page);
        const row = page.locator(sel.feRow(KEY));
        await expect(row).toBeVisible({ timeout: 15_000 });
        await expect.soft(row).toHaveClass(/is-deleted/);
        await expect(row.getByTestId('deleted-chip')).toBeVisible();

        await openFileRowKebab(page, KEY);
        await page.getByRole('menuitem', { name: 'Restore' }).click();
        await expect(row.getByTestId('deleted-chip')).toHaveCount(0, { timeout: 15_000 });

        const current = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: KEY }));
        expect(await current.Body!.transformToString()).toBe('three');
        expect(await versionsOf(s3)).toBe(3);

        // Hide deleted lists the folder as it is now: the file is back in it.
        await toggleShowDeleted(page);
        await expect(page.locator(sel.feRow(KEY))).toBeVisible();
    });

    test('Delete version asks first, holds for Undo, and only then deletes that version', async ({ extensionPage: page, openSeededExplorerView, s3 }) => {
        await openSeededExplorerView({ bucketPath: BUCKET });

        await openFileRowKebab(page, KEY);
        await page.getByRole('menuitem', { name: 'Version history' }).click();
        const dialog = page.getByTestId('version-history');
        const rows = dialog.getByTestId('version-row');
        await expect(rows).toHaveCount(3, { timeout: 15_000 });
        // The current file has no Delete version: it opens on the version below it.
        await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true');

        await dialog.getByTestId('version-history-purge').click();
        await expect(dialog.getByTestId('version-history-confirm')).toContainText('It frees');
        await dialog.getByTestId('version-history-confirm-purge').click();
        await expect(rows).toHaveCount(2);
        await expect.soft(rows.nth(1)).toHaveAttribute('aria-selected', 'true');

        await dialog.getByTestId('version-history-undo').click();
        await expect(rows).toHaveCount(3);
        expect(await versionsOf(s3)).toBe(3);

        await rows.nth(1).click();
        await dialog.getByTestId('version-history-purge').click();
        await dialog.getByTestId('version-history-confirm-purge').click();
        await expect(rows).toHaveCount(2);
        // Sent once the five seconds of Undo run out.
        await expect.poll(() => versionsOf(s3), { timeout: 15_000 }).toBe(2);
        const current = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: KEY }));
        expect(await current.Body!.transformToString()).toBe('three');
    });
});
