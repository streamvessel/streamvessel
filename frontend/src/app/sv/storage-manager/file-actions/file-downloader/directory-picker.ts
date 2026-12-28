import { Injectable } from '@angular/core';

/** What `lib.dom` does not declare yet: the File System Access API's folder picker. */
interface PickerWindow {
    showDirectoryPicker?(options?: {
        id?: string;
        mode?: 'read' | 'readwrite';
        startIn?: 'downloads' | 'documents' | 'desktop';
    }): Promise<FileSystemDirectoryHandle>;
}

/**
 * What the picker refuses, said before it opens: Chrome's picker turns down the Downloads folder
 * itself ("it contains system files"), and the home and Desktop folders too, while it takes any
 * folder inside them.
 */
export const PICKER_NOTE = 'Downloads itself cannot be chosen: pick or create a folder inside it.';

/**
 * The browser's own "choose a folder" dialog, where it has one: Chromium on the web, the
 * extension page and Electron do; Firefox and Safari do not. A web API rather than a `chrome.*`
 * one, so it is one class for every target and answers by feature detection.
 */
@Injectable({ providedIn: 'root' })
export class DirectoryPicker {

    get available(): boolean {
        return typeof (window as PickerWindow).showDirectoryPicker === 'function';
    }

    /**
     * Rejects with an `AbortError` when the user closes the dialog. Needs a user gesture, so call
     * it from the click that asked for it, not after an await.
     */
    pick(): Promise<FileSystemDirectoryHandle> {
        // `id` makes the dialog open where the last batch went; the first time, in Downloads.
        return (window as PickerWindow).showDirectoryPicker({ id: 'sv-download', mode: 'readwrite', startIn: 'downloads' });
    }
}
