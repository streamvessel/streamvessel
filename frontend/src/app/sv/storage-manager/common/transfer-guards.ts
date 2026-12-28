import { catchError, Observable, of } from 'rxjs';
import { map } from 'rxjs/operators';
import type { ConnectorRegistry } from '../connectors/connector-registry.service';
import { DEFAULT_CONNECTOR } from '../connectors/connector-id';
import { ConnectionScope, sameStorage as isSameStorage } from './connection-scope';
import { ExplorerItem } from './explorer-item';

const INTO_ITSELF = 'a folder cannot be copied into itself';

/**
 * `destinationPath` is the destination folder's chain, scope root first, the
 * destination last.
 *
 * An empty chain is a bug, never a destination, so it refuses rather than allows.
 */
export function refuseTransfer(
    item: ExplorerItem,
    destinationPath: readonly string[],
    sameStorage = true,
    targetName?: string,
): string | null {
    if (!sameStorage) { return null; }
    if (destinationPath.length === 0) { return 'this is not a valid destination'; }
    if (destinationPath.includes(item.id)) {
        return INTO_ITSELF;
    }
    if (!targetName && item.parentId === destinationPath[destinationPath.length - 1]) {
        return 'already in this folder';
    }
    return null;
}

/**
 * `refuseTransfer`'s first rule where the two ends are different connections, which may still reach
 * one bucket: the copy would then list its own output and copy that too. Compares ids rather than
 * the destination's chain, which starts at that connection's own scope. Asks the connector only
 * about a copy that would land inside itself, so any other answers in the same tick.
 */
export function refuseIntoItselfElsewhere(
    connectors: Pick<ConnectorRegistry, 'for'>,
    source: ConnectionScope,
    destination: ConnectionScope,
    item: ExplorerItem,
    destinationPrefix: string,
): Observable<string | null> {
    if (!item.isFolder || isSameStorage(source, destination) || source.rootId !== destination.rootId
        || (source.connector ?? DEFAULT_CONNECTOR) !== (destination.connector ?? DEFAULT_CONNECTOR)
        || !destinationPrefix.startsWith(item.id)) {
        return of(null);
    }
    return (connectors.for(source).sameBucket?.(source, destination) ?? of(false)).pipe(
        map(same => same ? INTO_ITSELF : null),
        catchError(() => of(null)));
}
