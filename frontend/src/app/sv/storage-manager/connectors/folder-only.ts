import { map, MonoTypeOperatorFunction } from 'rxjs';
import type { ExplorerItem } from '../common/explorer-item';

/**
 * `Connector.item` for an id written with its trailing slash, where the store answers a name
 * rather than a folder: `docs/` names the folder alone, so a file called `docs` is not there.
 */
export function folderOnlyFor(id: string): MonoTypeOperatorFunction<ExplorerItem | undefined> {
    return map(row => id.endsWith('/') && row && !row.isFolder ? undefined : row);
}
