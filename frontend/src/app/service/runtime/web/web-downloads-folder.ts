import { Injectable } from '@angular/core';
import { DownloadsFolder } from '../downloads-folder';

/** No API writes into the download folder by path here: the folder picker stands in for it. */
@Injectable()
export class WebDownloadsFolder extends DownloadsFolder {
    readonly available = false;

    async prepare(): Promise<boolean> {
        return false;
    }

    async save(_url: string, _path: string): Promise<void> {
        throw new Error('This app cannot save into the download folder by path.');
    }
}
