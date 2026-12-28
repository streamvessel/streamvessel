import { ConnectionScope } from "../common/connection-scope";

export interface SearchFolderEvent {
    storageDescriptor: ConnectionScope;
    /** Absolute id of the folder to search within, trailing-slashed. */
    prefix: string;
}
