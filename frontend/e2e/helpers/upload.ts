import { type Page, expect } from '@playwright/test';
import path from 'node:path';
import { sel } from './selectors';

export type PickedFile = { name: string; content?: string };

export type PickFilesOptions = {
    /** Defaults to the explorer toolbar's Upload button. The two-pane view scopes it. */
    trigger?: string;
    /** Wait for the picker dialog to close before returning. */
    awaitDialogClose?: boolean;
};

/**
 * A pick closes the upload panel, and the panel swallows a toggle for the 100 ms of its
 * close animation: a second pick straight after the first would click into nothing and
 * then wait on an input the closing panel is about to destroy.
 */
async function openUploadPanel(page: Page, trigger: string): Promise<void> {
    await expect(page.locator(sel.overlayPanel)).toHaveCount(0);
    await page.locator(trigger).click();
}

/**
 * Click an upload trigger, then hand the hidden input a set of in-memory files.
 *
 * The input is `display: none` by design, so it is awaited with toBeAttached —
 * toBeVisible would be wrong here, not merely stricter.
 */
export async function pickFiles(
    page: Page,
    files: PickedFile[],
    opts: PickFilesOptions = {},
): Promise<void> {
    await openUploadPanel(page, opts.trigger ?? sel.explorerUploadButton);
    await expect(page.locator(sel.fileUploadInput)).toBeAttached();
    await page.locator(sel.fileUploadInput).setInputFiles(files.map(f => ({
        name: f.name,
        mimeType: 'text/plain',
        buffer: Buffer.from(f.content ?? 'payload'),
    })));

    if (opts.awaitDialogClose) {
        await expect(page.locator(sel.uploadDialog)).toBeHidden();
    }
}

/**
 * Folder upload. Takes a directory path rather than buffers: only a real directory
 * populates webkitRelativePath, which is what FileUploaderComponent reads and what
 * makes the entries group under a folder row.
 */
export async function pickFolder(page: Page, dirPath: string): Promise<void> {
    await openUploadPanel(page, sel.explorerUploadButton);
    await expect(page.locator(sel.folderUploadInput)).toBeAttached();
    await page.locator(sel.folderUploadInput).setInputFiles(dirPath);
}

/** The folder-upload fixture directory, which two specs drive uploads from. */
export const FOLDER_UPLOAD_FIXTURE = path.join(__dirname, '..', 'fixtures', 'folder-upload');

/** The S3 error envelope the upload-failure specs stub PUT responses with. */
export function s3ErrorXml(code: string, message: string): string {
    return `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message></Error>`;
}
