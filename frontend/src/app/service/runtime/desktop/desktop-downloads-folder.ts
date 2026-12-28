import { Injectable } from '@angular/core';
import { DownloadsFolder } from '../downloads-folder';
import { bytesOrLink } from './bytes-or-link';

/**
 * The main process writes into Downloads by path (`electron/main/ipc/downloads.ts`), fetching the
 * link itself so the body never passes through the renderer. A `blob:` link is the exception: it
 * names memory of this page, so its bytes are read here and sent over.
 */
@Injectable()
export class DesktopDownloadsFolder extends DownloadsFolder {
    readonly available = !!window.electronAPI?.downloads;

    // An app writing to its own user's Downloads folder needs no permission.
    async prepare(): Promise<boolean> {
        return this.available;
    }

    async save(url: string, path: string): Promise<void> {
        await window.electronAPI.downloads.save(await bytesOrLink(url), path);
    }
}
