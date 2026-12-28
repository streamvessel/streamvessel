import { catchError, defaultIfEmpty, Observable, of, switchMap, take, throwError } from 'rxjs';
import type { Connector } from '../../connectors/connector';
import { folderPage } from '../../connectors/folder-page';
import type { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem, parentOf, rowFor } from '../../common/explorer-item';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { UnsupportedOnTarget } from '../../service/dto/unsupported-on-target';

/** Pages of the parent folder read looking for one item, at most 1000 entries each, where the
 *  connector cannot describe the item itself. */
export const FIND_ITEM_MAX_PAGES = 10;

/**
 * The row the explorer would show for `id`: its size, level and whether it is a folder (`docs`
 * written without its slash). Undefined where nothing is there. Emits once. A slashed id names
 * the folder alone (see `Connector.item`).
 *
 * Asked of the connector's `item` where it has one: one lookup, whatever the size of the folder.
 * Without it, or where it refuses (an id it cannot describe, a backend without the lookup), the
 * parent folder is paged instead, and an item past FIND_ITEM_MAX_PAGES pages reads as missing.
 *
 * Linked files open from this row so the editor saves with If-Match and only offers editing
 * where the level allows.
 */
export function findItem(connector: Connector, scope: ConnectionScope, id: string): Observable<ExplorerItem | undefined> {
    if (!connector.item) {
        return pageFor(connector, scope, id);
    }
    return connector.item(scope, id).pipe(
        take(1),
        // A lookup that completes without an answer is nothing there, never silence.
        defaultIfEmpty(undefined),
        catchError(error => error instanceof UnsupportedByConnector || error instanceof UnsupportedOnTarget
            ? pageFor(connector, scope, id)
            : throwError(() => error)));
}

function pageFor(connector: Connector, scope: ConnectionScope, id: string): Observable<ExplorerItem | undefined> {
    const bare = id.replace(/\/$/, '');
    const parentId = parentOf(bare);
    // One page at a time; the next is requested only if the item was not on this one.
    const search = (token: string | undefined, pages: number): Observable<ExplorerItem | undefined> =>
        folderPage(connector, scope, parentId, token ? { token } : undefined).pipe(
            take(1),
            switchMap(listing => {
                const row = rowFor(listing.rows, id);
                return row || !listing.nextToken || pages >= FIND_ITEM_MAX_PAGES
                    ? of(row)
                    : search(listing.nextToken, pages + 1);
            }));
    return search(undefined, 1);
}
