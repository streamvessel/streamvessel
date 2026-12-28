import type { Page } from '@playwright/test';

const SAVED = 'e2e-saved';

/**
 * The browser's save dialog is native, so nothing here can click it. It is answered with a file in
 * the origin's private folder: the same handle type, written to the disk by the same browser code.
 */
export async function answerSaveDialog(page: Page): Promise<void> {
    await page.evaluate(async folder => {
        const root = await navigator.storage.getDirectory();
        await root.removeEntry(folder, { recursive: true }).catch(() => undefined);
        const dir = await root.getDirectoryHandle(folder, { create: true });
        (window as any).showSaveFilePicker = async (options: { suggestedName: string }) => {
            // The real one refuses a call that no click led to.
            if (!navigator.userActivation.isActive) { throw new DOMException('no user gesture', 'SecurityError'); }
            return dir.getFileHandle(options.suggestedName, { create: true });
        };
    }, SAVED);
}

/** What the save folder holds: each file's name, size and SHA-256. */
export function savedFiles(page: Page): Promise<{ name: string; size: number; sha256: string }[]> {
    return page.evaluate(async folder => {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder);
        const files = [];
        for await (const handle of (dir as any).values()) {
            const file: File = await handle.getFile();
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
            files.push({ name: file.name, size: file.size,
                sha256: Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') });
        }
        return files;
    }, SAVED);
}
