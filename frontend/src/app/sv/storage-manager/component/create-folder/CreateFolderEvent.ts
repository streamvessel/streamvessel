import { ConnectionScope } from "../../common/connection-scope";

export interface CreateFolderEvent {
    storageDescriptor: ConnectionScope,
    key: string,
}
