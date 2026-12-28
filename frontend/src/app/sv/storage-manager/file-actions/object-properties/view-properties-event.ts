import { PlacePermission } from '../../common/access-level';
import { ConnectionScope } from '../../common/connection-scope';

export interface ViewPropertiesEvent {
    storageDescriptor: ConnectionScope,
    key: string,
    /** The object's own level. Absent falls back to the connection maximum. */
    permission?: PlacePermission,
    /** The item's name and scope-relative path as the views show them. Absent: read off `key`,
     *  which only reads right where ids are keys, as on S3. */
    name?: string,
    displayPath?: string,
}
