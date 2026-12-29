import { ConnectionScope } from "../../common/connection-scope";
import { ExplorerItem } from "../../common/explorer-item";


export interface DeleteObjectEvent {
    storageDescriptor: ConnectionScope;
    items: ExplorerItem[];
    /** Past the trash (`Connector.deleteForGood`). */
    forGood?: boolean;
}
