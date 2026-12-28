import { canDelete, canWrite, denialReason, DenyPlace, permissionAt, PlacePermission } from './access-level';
import { ConnectionScope, scopeRoot } from './connection-scope';
import { ExplorerItem } from './explorer-item';

/** Why `item` cannot be renamed in `scope`, or '' when it can. */
export function renameRefusal(scope: ConnectionScope, item: Pick<ExplorerItem, 'id' | 'permission'>,
                              parentPermission: PlacePermission | null | undefined, here: DenyPlace): string {
    if (item.id === scopeRoot(scope)) {
        return 'The top folder of a connection cannot be renamed';
    }
    return renameDenial(permissionAt(item.permission, scope?.permission),
                        permissionAt(parentPermission, scope?.permission), here);
}

function renameDenial(item: PlacePermission | undefined, parent: PlacePermission | undefined,
                      here: DenyPlace): string {
    if (!canDelete(item)) {
        return denialReason(item, { ...here, needs: ['delete'] });
    }
    return canWrite(parent)
        ? ''
        : denialReason(parent, { name: 'the folder it is in', needs: ['write'] });
}

