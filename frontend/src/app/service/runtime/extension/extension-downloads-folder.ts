import { Injectable } from '@angular/core';
import { DownloadsFolder } from '../downloads-folder';

/**
 * `chrome.downloads`, behind the optional `downloads` permission: a required one would disable
 * the extension on update until each user accepted "Manage your downloads". Chrome fetches the URL
 * itself, so a presigned link streams to disk and no byte passes through this page.
 */
@Injectable()
export class ExtensionDownloadsFolder extends DownloadsFolder {
    readonly available = true;

    prepare(): Promise<boolean> {
        return chrome.permissions.request({ permissions: ['downloads'] });
    }

    async save(url: string, path: string): Promise<void> {
        const filename = path.split('/').map(portable).join('/');
        const id = await chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
        await settled(id);
    }
}

/** Extensions Windows runs rather than opens, which `chrome.downloads` refuses outright. */
const SHELL_EXTENSIONS = new Set(['lnk', 'local', 'scf', 'url', 'desktop']);
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

/**
 * A name `chrome.downloads` takes. It refuses any path segment its own download names could not
 * produce (`net::IsSafePortablePathComponent`): a leading dot or space, a `~`, an invisible format
 * character, a Windows device name, a shortcut extension. Each is changed the least it can be, so
 * `.gitignore` lands as `_gitignore` rather than failing, and its folder with it.
 */
export function portable(segment: string): string {
    let name = segment.replace(/\p{Cf}/gu, '').replace(/~/g, '_').replace(/^[.\s]/, '_').replace(/[.\s]+$/, '');
    if (WINDOWS_RESERVED.test(name)) { name = `_${name}`; }
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
    if (SHELL_EXTENSIONS.has(ext)) { name = `${name}_`; }
    return name || 'download';
}

/**
 * Resolves when the download is complete, rejects when it is interrupted or removed: a file Chrome
 * holds as dangerous until the user decides is erased when they discard it, with no state change.
 */
function settled(id: number): Promise<void> {
    return new Promise((resolve, reject) => {
        const finish = (state: string | undefined, error: string | undefined): boolean => {
            if (state === 'complete') {
                resolve();
            } else if (state === 'interrupted') {
                reject(new Error(`The download was interrupted (${error ?? 'unknown reason'})`));
            } else {
                return false;
            }
            chrome.downloads.onChanged.removeListener(listener);
            chrome.downloads.onErased.removeListener(erased);
            return true;
        };
        const listener = (delta: chrome.downloads.DownloadDelta): void => {
            if (delta.id === id) { finish(delta.state?.current, delta.error?.current); }
        };
        const erased = (erasedId: number): void => {
            if (erasedId === id) { finish('interrupted', 'removed'); }
        };
        chrome.downloads.onChanged.addListener(listener);
        chrome.downloads.onErased.addListener(erased);
        // A small file can finish before the listener is in place: ask once it is.
        chrome.downloads.search({ id }).then(([item]) => finish(item?.state, item?.error), () => undefined);
    });
}
