import { Injectable } from '@angular/core';

/** What `lib.dom` does not declare yet: the File System Access API's save dialog. */
interface PickerWindow {
    showSaveFilePicker?(options?: {
        id?: string;
        suggestedName?: string;
        startIn?: 'downloads';
    }): Promise<FileSystemFileHandle>;
}

/** `remove` is Chromium's own, so `lib.dom` leaves it out. */
type RemovableHandle = FileSystemFileHandle & { remove?(): Promise<void> };

/**
 * The browser's own "save as" dialog, where it has one: Chrome and Edge do; Firefox, Safari and
 * Brave do not. A web API rather than a `chrome.*` one, so it answers by feature detection.
 */
@Injectable({ providedIn: 'root' })
export class SaveFilePicker {

    get available(): boolean {
        return typeof (window as PickerWindow).showSaveFilePicker === 'function';
    }

    /**
     * The file the user chose, or undefined when they closed the dialog. Needs a user gesture, so
     * call it before anything slow is awaited. `name` is one the system accepts (`localName`).
     */
    async pick(name: string): Promise<FileSystemFileHandle | undefined> {
        try {
            return await (window as PickerWindow).showSaveFilePicker({ id: 'sv-save', suggestedName: name, startIn: 'downloads' });
        } catch (error) {
            if ((error as DOMException)?.name === 'AbortError') { return undefined; }
            throw error;
        }
    }
}

/**
 * Removes the empty file the dialog left behind when nothing was written to it. The browser keeps
 * what is being written apart until the end, so a failed write leaves the file empty. One that is
 * not empty is somebody's, and stays.
 */
export async function discardEmpty(file: RemovableHandle): Promise<void> {
    try {
        if ((await file.getFile()).size === 0) { await file.remove?.(); }
    } catch {
        // Already gone, or not ours to remove: the failure being reported is the one that counts.
    }
}
