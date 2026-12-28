import { catchError, defaultIfEmpty, map, Observable, of, switchMap, take } from 'rxjs';
import type { Connector } from '../../connectors/connector';
import type { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem, parentOf } from '../../common/explorer-item';

/** Folders climbed looking for one that still exists, before settling on the scope's root. */
export const REVEAL_MAX_CLIMB = 20;

/**
 * Where a revealed id lands: the folder it names, the file it names (shown selected in its folder),
 * or, when it is gone, the nearest folder above it that is still there. `unknown` is an id the
 * connector would not or could not describe: the pane goes where the id says and looks for it in
 * the listing, and says nothing is gone.
 */
export type RevealTarget =
    | { kind: 'folder'; folderId: string }
    | { kind: 'file'; item: ExplorerItem }
    | { kind: 'missing'; folderId: string }
    | { kind: 'unknown'; folderId: string };

/** A lookup that answered neither "here it is" nor "nothing is there". */
const UNKNOWN = Symbol('unknown');

/**
 * Finds out what `id` names now, with `Connector.item` (one lookup, whatever the size of the
 * folder). A link can outlive what it names, and a folder may be written without its slash, so
 * neither the link nor the path decides. `root` is the scope's root folder: nothing above it is
 * shown, and an id outside it opens the root.
 *
 * Only the connector's own "nothing there" counts as gone. A connector without the lookup, or one
 * that refuses it (a backend without the item route, a policy that answers 403), is `unknown`: never
 * paged for, since a search that runs out of pages is no proof that something is gone.
 */
export function revealTarget(connector: Connector, scope: ConnectionScope, id: string, root = ''): Observable<RevealTarget> {
    if (!id || id === root || !id.startsWith(root)) {
        return of({ kind: 'folder', folderId: root });
    }
    return lookup(connector, scope, id).pipe(
        switchMap((item): Observable<RevealTarget> => {
            if (item === UNKNOWN) return of({ kind: 'unknown', folderId: id.endsWith('/') ? id : parentOf(id) });
            if (item?.isFolder) return of({ kind: 'folder', folderId: item.id });
            if (item) return of({ kind: 'file', item });
            return nearestFolder(connector, scope, parentOf(id), root).pipe(map(folderId => ({ kind: 'missing', folderId })));
        }));
}

function lookup(connector: Connector, scope: ConnectionScope, id: string): Observable<ExplorerItem | undefined | typeof UNKNOWN> {
    if (!connector.item) {
        return of(UNKNOWN);
    }
    return connector.item(scope, id).pipe(
        take(1),
        // A lookup that completes without an answer is nothing there, never silence.
        defaultIfEmpty(undefined),
        catchError(() => of(UNKNOWN)));
}

/**
 * `folderId` if it is there, else the nearest folder above it that is, no higher than `root`: an
 * emptied S3 prefix stops existing, and so may its parents. A lookup that does not answer counts
 * as there, where the listing will say what is wrong.
 */
function nearestFolder(connector: Connector, scope: ConnectionScope, folderId: string, root: string, climbed = 0): Observable<string> {
    if (folderId === root || !folderId.startsWith(root) || climbed >= REVEAL_MAX_CLIMB) {
        return of(folderId.startsWith(root) ? folderId : root);
    }
    return lookup(connector, scope, folderId).pipe(
        switchMap(item => item === UNKNOWN || item?.isFolder
            ? of(folderId)
            : nearestFolder(connector, scope, parentOf(folderId), root, climbed + 1)));
}
