import { ExplorerItem } from '../../common/explorer-item';
import { checkKeyLength, checkNameShape, NameCheck } from '../../file-actions/rename/rename-name';

export interface FolderNameCheck extends NameCheck {
    /** The folder already holding this name, which the dialog offers to open instead. */
    existing?: ExplorerItem;
}

/**
 * `siblings` is what the parent held when the dialog opened, so a clash is caught
 * before Create rather than after it: on S3 a second create of a prefix succeeds
 * silently, and the user is never told the folder was already there.
 */
export function checkFolderName(name: string, parentId: string, siblings: readonly ExplorerItem[],
                                limitKeyBytes: boolean): FolderNameCheck {
    const shape = checkNameShape(name);
    if (!shape.ok) {
        return shape;
    }
    // S3 can hold an object and a prefix of one name: the folder is the one to offer.
    const folder = siblings.find(row => row.name === name && row.isFolder);
    if (folder) {
        return { ok: false, message: 'A folder with this name already exists.', existing: folder };
    }
    if (siblings.some(row => row.name === name)) {
        return { ok: false, message: 'A file with this name already exists.' };
    }
    return checkKeyLength(`${parentId}${name}/`, limitKeyBytes);
}
