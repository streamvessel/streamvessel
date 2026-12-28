import { ExplorerItem, folderPath } from './explorer-item';
import { sameScopedStorage, StorageRef } from './connection-scope';

/**
 * The slash-free paths of a cut, and the test for whether a row is going with it.
 * A held folder covers its contents: the pending move includes them.
 */
export class CutPaths {
    static readonly EMPTY = new CutPaths([]);

    /**
     * What a clipboard hold dims: a move, held against the storage on screen.
     * A copy dims nothing, and neither does a cut from another bucket — those rows
     * are not here, and the same key may legitimately exist in both.
     */
    static from(
        contents: { storageDescriptor: StorageRef; items: ExplorerItem[]; action: 'copy' | 'move' } | null,
        onScreen: StorageRef | null,
    ): CutPaths {
        return contents?.action === 'move' && sameScopedStorage(contents.storageDescriptor, onScreen)
            ? new CutPaths(contents.items)
            : CutPaths.EMPTY;
    }

    private readonly exact = new Set<string>();
    private readonly folders = new Set<string>();

    constructor(items: ExplorerItem[]) {
        for (const item of items) {
            const path = folderPath(item);
            this.exact.add(path);
            if (item.isFolder) {
                this.folders.add(path);
            }
        }
    }

    /** Called per rendered row per CD cycle — keep this O(path depth). */
    covers(path: string): boolean {
        if (this.exact.has(path)) {
            return true;
        }
        if (this.folders.size === 0) {
            return false;
        }
        for (let cut = path.indexOf('/'); cut !== -1; cut = path.indexOf('/', cut + 1)) {
            if (this.folders.has(path.slice(0, cut))) {
                return true;
            }
        }
        return false;
    }

    coversItem(item: ExplorerItem): boolean {
        return this.covers(folderPath(item));
    }
}
