import { ConnectionScope } from '../../common/connection-scope';

/**
 * A request to upload into the folder a row-menu click targeted. Carries an
 * absolute prefix rather than a node, so both explorer views can raise and honour
 * it; resolving an item to its destination folder is containingPrefix().
 */
export interface UploadRequestEvent {
    storageDescriptor: ConnectionScope;
    prefix: string;
}
