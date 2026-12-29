import { type ElementHandle, type Locator, type Page } from '@playwright/test';

export type DragOpts = { modifiers?: Array<'Control' | 'Meta'> };

export type DragEnd = string | Locator;

/**
 * Performs an internal drag-and-drop between two rows by synthesizing DragEvents
 * with a shared DataTransfer. The source's own dragstart handler writes the payload,
 * so the drag format lives only in FileDropAreaDirective. Modifiers translate to
 * ctrlKey/metaKey on the dispatched events.
 *
 * Pass Locators, not selectors, whenever more than one pane is open: a bare selector
 * resolves against the whole document and finds the first pane for both ends.
 */
export async function dragRowToRow(
    page: Page,
    src: DragEnd,
    dest: DragEnd,
    opts: DragOpts = {},
): Promise<void> {
    const ctrlKey = !!opts.modifiers?.includes('Control');
    const metaKey = !!opts.modifiers?.includes('Meta');

    const srcLocator = typeof src === 'string' ? page.locator(src).first() : src;
    const destLocator = typeof dest === 'string' ? page.locator(dest).first() : dest;

    // Without this, a preceding expandFolder() click can race with the child row
    // rendering and elementHandle() times out on a row that is not there yet.
    // Self-drop waits twice, harmlessly.
    await srcLocator.waitFor({ state: 'attached' });
    await destLocator.waitFor({ state: 'attached' });

    // Both resolutions inside the try: elementHandle() throws rather than resolving
    // null, so resolving above would leak the source handle when the destination fails.
    let srcHandle: ElementHandle<SVGElement | HTMLElement> | null = null;
    let destHandle: ElementHandle<SVGElement | HTMLElement> | null = null;
    try {
        srcHandle = await srcLocator.elementHandle();
        destHandle = await destLocator.elementHandle();
        await page.evaluate(
            ({ src, dest, ctrlKey, metaKey }) => {
                const dt = new DataTransfer();

                src.dispatchEvent(new DragEvent('dragstart', {
                    bubbles: true, cancelable: true, dataTransfer: dt, ctrlKey, metaKey,
                }));

                for (const type of ['dragenter', 'dragover'] as const) {
                    dest.dispatchEvent(new DragEvent(type, {
                        bubbles: true, cancelable: true, dataTransfer: dt, ctrlKey, metaKey,
                    }));
                }

                dest.dispatchEvent(new DragEvent('drop', {
                    bubbles: true, cancelable: true, dataTransfer: dt, ctrlKey, metaKey,
                }));
            },
            { src: srcHandle, dest: destHandle, ctrlKey, metaKey },
        );
    } finally {
        await srcHandle?.dispose();
        await destHandle?.dispose();
    }
}

/** The format the explorer's own drags carry (`EXPLORER_DRAG_TYPE`). Written out: importing it pulls a runtime src/ module into the e2e bundle. */
const EXPLORER_DRAG_TYPE = 'application/x-streamvessel-items';

/** What a row's own dragstart writes, read back without dropping it anywhere. */
export async function dragPayloadOf(row: Locator): Promise<string> {
    await row.waitFor({ state: 'attached' });
    return row.evaluate((element, type) => {
        const dt = new DataTransfer();
        element.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        element.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
        return dt.getData(type);
    }, EXPLORER_DRAG_TYPE);
}

/**
 * Drops `payload` on a row as a drag from another tab or window arrives: the data alone, with no
 * dragstart in this page, so no pane here is the one it left.
 */
export async function dropPayloadOnRow(dest: Locator, payload: string): Promise<void> {
    await dest.waitFor({ state: 'attached' });
    await dest.evaluate((element, { type, payload }) => {
        const dt = new DataTransfer();
        dt.setData(type, payload);
        for (const kind of ['dragenter', 'dragover', 'drop'] as const) {
            element.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: dt }));
        }
    }, { type: EXPLORER_DRAG_TYPE, payload });
}

export type DroppedFile = { name: string; content: string };

/**
 * Performs an external file drop onto a row. Synthesizes a DataTransfer whose
 * .files contains the given files and whose .items[i].webkitGetAsEntry() returns
 * a FileSystemFileEntry-shape that calls cb(file) synchronously. Folder drops are
 * not covered (no recursive directory entry synthesis).
 */
export async function dropFilesOnRow(
    page: Page,
    destSelector: string,
    files: DroppedFile[],
): Promise<void> {
    // Same rendering race as dragRowToRow — wait for the target row first.
    await page.locator(destSelector).first().waitFor({ state: 'attached' });

    await page.evaluate(
        ({ destSelector, files }) => {
            const dest = document.querySelector(destSelector) as HTMLElement | null;
            if (!dest) throw new Error(`drop target not found: ${destSelector}`);

            // Build File objects and a DataTransfer for the native files list.
            const dt = new DataTransfer();
            const fileObjects = files.map(f => new File([f.content], f.name));
            fileObjects.forEach(f => dt.items.add(f));

            // Native DataTransferItem.webkitGetAsEntry() returns null for
            // programmatically-added items (browser security restriction). The
            // directive checks entry.isFile before calling item.getAsFile(), so we
            // temporarily patch the prototype to return a minimal FileSystemFileEntry
            // shape keyed by filename. We restore it immediately after the drop so
            // there is no cross-test pollution.
            const proto = DataTransferItem.prototype as any;
            const originalWebkitGetAsEntry = proto.webkitGetAsEntry;
            const fileMap = new Map<string, File>(fileObjects.map(f => [f.name, f]));

            proto.webkitGetAsEntry = function(this: DataTransferItem) {
                const f = this.getAsFile();
                if (f && fileMap.has(f.name)) {
                    return {
                        isFile: true,
                        isDirectory: false,
                        file: (cb: (file: File) => void) => cb(f),
                    };
                }
                return originalWebkitGetAsEntry
                    ? originalWebkitGetAsEntry.call(this)
                    : null;
            };

            try {
                for (const type of ['dragenter', 'dragover'] as const) {
                    dest.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
                }
                dest.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
            } finally {
                proto.webkitGetAsEntry = originalWebkitGetAsEntry;
            }
        },
        { destSelector, files },
    );
}

/**
 * Drags with the real mouse. Unlike dragRowToRow's synthetic events, Chromium decides whether
 * the drag starts, so this catches a source that is not draggable or a drag something cancels.
 * Hold Control for a copy.
 */
export async function mouseDrag(
    page: Page,
    src: DragEnd,
    dest: DragEnd,
    opts: DragOpts = {},
): Promise<void> {
    const srcLocator = typeof src === 'string' ? page.locator(src).first() : src;
    const destLocator = typeof dest === 'string' ? page.locator(dest).first() : dest;
    await srcLocator.scrollIntoViewIfNeeded();
    const from = await srcLocator.boundingBox();
    const to = await destLocator.boundingBox();
    if (!from || !to) {
        throw new Error('mouseDrag: an end of the drag is not on screen');
    }
    const modifier = opts.modifiers?.[0];
    if (modifier) { await page.keyboard.down(modifier); }
    try {
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await page.mouse.down();
        await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2 + 8, { steps: 4 });
        await page.mouse.move(to.x + to.width / 2, to.y + Math.min(to.height / 2, 14), { steps: 12 });
        await page.mouse.up();
    } finally {
        if (modifier) { await page.keyboard.up(modifier); }
    }
}
