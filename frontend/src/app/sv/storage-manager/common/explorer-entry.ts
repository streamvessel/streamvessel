import { S3Object } from '../service/dto/s3-object';
import { ConnectionScope, toRelativeKey } from './connection-scope';
import { getFileExtension } from './key-path';
import { ExplorerItem, parentOf } from './explorer-item';
import { PlacePermission } from './access-level';

/**
 * One row, built the way a listing of `parentId` would build it. `parentId` is the
 * absolute folder id — '' or trailing-slashed — and a prefix of `obj.key`.
 *
 * Both builders derive `id` from key syntax, so a connector whose ids are opaque must
 * publish no `entry` on ExplorerChange and let the view re-list instead.
 */
export function fileEntry(sd: ConnectionScope | undefined, parentId: string, obj: S3Object): ExplorerItem {
    const name = obj.key.substring(parentId.length);
    return {
        id: obj.key,
        parentId: parentOf(obj.key),
        name,
        displayPath: toRelativeKey(sd, obj.key),
        isFolder: false,
        extension: getFileExtension(name),
        size: obj.size,
        lastModified: obj.lastModified,
        permission: obj.permission,
        ...(obj.history ? { history: obj.history } : {}),
        ...(obj.deleted ? { deleted: true as const } : {}),
    };
}

export function folderEntry(sd: ConnectionScope | undefined, parentId: string, name: string,
                            permission: PlacePermission | undefined): ExplorerItem {
    const id = `${parentId}${name}/`;
    return {
        id,
        parentId,
        name,
        displayPath: toRelativeKey(sd, id),
        isFolder: true,
        extension: '',
        permission,
    };
}
