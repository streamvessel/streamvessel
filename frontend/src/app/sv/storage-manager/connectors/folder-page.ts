import { Observable } from 'rxjs';
import { ConnectionScope } from '../common/connection-scope';
import { Connector, FolderPage, PageOptions } from './connector';

/**
 * A page of `parentId` from any connector: its own `listItemsPage` where it pages, otherwise its
 * whole `listItems` as one final page. Asking a non-paging connector for a page after the first is
 * a caller bug, since it never handed out a token.
 */
export function folderPage(connector: Connector, scope: ConnectionScope, parentId: string,
                           opts?: PageOptions): Observable<FolderPage> {
    return connector.listItemsPage?.(scope, parentId, opts) ?? connector.listItems(scope, parentId, opts);
}
