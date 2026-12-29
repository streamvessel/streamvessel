import { catchError, EMPTY, expand, map, Observable, of, reduce } from 'rxjs';
import { ExplorerItem } from '../common/explorer-item';
import { compareKeys, lastKey } from '../common/key-order';
import { plural } from '../common/plural';
import { ItemCapabilities } from './capabilities';
import { FolderPage } from './connector';
import { userFacing } from '../../../service/user-facing-error';

/**
 * What a deleted row (Show deleted) may do: be brought back, and a file's history read. A folder
 * has no history of its own.
 */
const DELETED_CAPABILITIES: ItemCapabilities = Object.freeze({
    view: false, editText: false, rename: false, copy: false, move: false, trash: false, delete: false,
    download: false, export: false, properties: false, restore: true, history: true, share: false, write: false,
});

export function deletedRowCapabilities(item: ExplorerItem): ItemCapabilities {
    return item.isFolder ? { ...DELETED_CAPABILITIES, history: false } : DELETED_CAPABILITIES;
}

/** What to say after a restore that left `count` files deleted, since Azure cannot copy an archived version. */
export function stillArchived(count: number, inFolder: boolean): Error {
    return userFacing(new Error(!inFolder
        ? 'This file\'s newest version is in the Archive tier. Move it to another tier in the Azure portal first.'
        : `${plural(count, 'file')} ${count === 1 ? 'stays' : 'stay'} deleted: the newest version is in the Archive tier. `
            + 'Move it to another tier in the Azure portal first.'));
}

export function noEarlierVersion(): Error {
    return userFacing(new Error('This file has no earlier version to bring back.'));
}

/** How many pages of a folder's current sub-folders one Show deleted page reads, at most. */
const LIVE_FOLDER_PAGES = 5;

/** The sub-folders one page of the folder's current listing names. */
export interface LiveFolders {
    ids: string[];
    next?: string;
}

/**
 * A history listing names every folder that ever held a file. One where nothing is current
 * any more is deleted: it is missing from the folder's current listing of sub-folders, read a
 * page at a time only as far as this page's last folder, at most `LIVE_FOLDER_PAGES` pages.
 * A folder past what was read, or a listing that fails, leaves the rows plain.
 */
export function markDeletedFolders(page: FolderPage, livePage: (token?: string) => Observable<LiveFolders>): Observable<FolderPage> {
    const folders = page.rows.filter(row => row.isFolder);
    if (!folders.length) { return of(page); }
    const lastFolder = lastKey(folders.map(folder => folder.id))!;
    return livePage().pipe(
        expand((live, index) => live.next && index + 1 < LIVE_FOLDER_PAGES
            && compareKeys(lastKey(live.ids) ?? '', lastFolder) < 0 ? livePage(live.next) : EMPTY),
        reduce((read, live) => ({
            ids: [...read.ids, ...live.ids],
            end: !live.next,
            // A page can hold no folders and still not be the last: what was read stops where it did.
            upTo: lastKey(live.ids) ?? read.upTo,
        }), { ids: [] as string[], end: false, upTo: undefined as string | undefined }),
        map(read => {
            const current = new Set(read.ids);
            const wasRead = (id: string) => read.end || (read.upTo !== undefined && compareKeys(id, read.upTo) <= 0);
            const deleted = (id: string) => !current.has(id) && wasRead(id);
            return folders.some(folder => deleted(folder.id))
                ? { ...page, rows: page.rows.map(row => row.isFolder && deleted(row.id) ? { ...row, deleted: true as const } : row) }
                : page;
        }),
        catchError(() => of(page)));
}
