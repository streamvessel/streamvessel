/** The part of Electron these need: the page's `startDrag`, and icons to drag with. */
export interface DragDeps<I extends DragIcon = DragIcon> {
    /** The OS's icon for a file, as Explorer shows it (`app.getFileIcon`). */
    fileIcon(file: string): Promise<I>;
    /** A plain square, for when the OS has no icon to give in time. */
    plainIcon(): I;
}

export interface DragIcon {
    isEmpty(): boolean;
}

export interface Dragger<I extends DragIcon = DragIcon> {
    isDestroyed(): boolean;
    startDrag(item: { file: string; files?: string[]; icon: I }): void;
}

/**
 * How long the OS may take to give the first file's icon. The drag waits on it, and it must
 * start while the button is still down.
 */
export const ICON_WAIT_MS = 150;

/**
 * Starts the OS's own drag of `files` from `contents`, so they can be dropped on Explorer, the
 * desktop or another program, which copies them. Electron refuses an empty icon, so the OS's icon
 * for the first file is used, or a plain one when there is none in time.
 */
export async function startOsDrag<I extends DragIcon>(contents: Dragger<I>, files: string[], deps: DragDeps<I>): Promise<void> {
    if (files.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ICON_WAIT_MS); });
    const icon = await Promise.race([deps.fileIcon(files[0]).catch((): undefined => undefined), late]);
    clearTimeout(timer);
    if (contents.isDestroyed()) return;
    contents.startDrag({ file: files[0], files, icon: icon && !icon.isEmpty() ? icon : deps.plainIcon() });
}

/** A 32-pixel square in a mid grey with an opaque border, as raw BGRA for `nativeImage.createFromBitmap`. */
export function plainIconBitmap(size = 32): Buffer {
    const bitmap = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const edge = x === 0 || y === 0 || x === size - 1 || y === size - 1;
            const at = (y * size + x) * 4;
            bitmap[at] = bitmap[at + 1] = bitmap[at + 2] = edge ? 0x60 : 0xc8;
            bitmap[at + 3] = edge ? 0xff : 0xc0;
        }
    }
    return bitmap;
}
