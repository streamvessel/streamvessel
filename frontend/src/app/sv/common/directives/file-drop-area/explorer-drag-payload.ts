import { StorageRef } from '../../../storage-manager/common/connection-scope';
import { THIS_PC_ID } from '../../../storage-manager/connectors/disk/disk-ids';
import { ConnectorId } from '../../../storage-manager/connectors/connector-id';

/** `types` is readable during dragover while the data is not, so a row can highlight
 *  for our drags only, and text from another program stops looking like ours. */
export const EXPLORER_DRAG_TYPE = 'application/x-streamvessel-items';

export interface ExplorerDragPayload {
    /** Storage the drag started in — identity only, and This PC's connector; the parse keeps nothing else. */
    source: StorageRef & { connector?: ConnectorId };
    /** `unknown[]`, not `ExplorerItem[]`: the parser checks only that this is a list,
     *  so each element is validated where it is read. */
    items: unknown[];
}

/** Any page can put this format on a drag and `source` decides which storage is read
 *  from, so nothing but the storage's identity survives the parse. */
export function parseExplorerDragPayload(raw: string): ExplorerDragPayload | null {
    let parsed: any;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }
    const source = parsed?.source;
    if (!Array.isArray(parsed?.items)
        || typeof source?.connectionId !== 'string'
        || typeof source?.rootId !== 'string') {
        return null;
    }
    return {
        // `connector` is dropped unless allow-listed: it decides which connector reads the items.
        // The copy finds a stored connection's from its record (`savedSourceConnector`); This PC
        // is stored nowhere, so its own is kept, for This PC alone, or a drag out of it would be read as S3.
        source: {
            connectionId: source.connectionId,
            rootId: source.rootId,
            ...(typeof source.rootPrefix === 'string' ? { rootPrefix: source.rootPrefix } : {}),
            ...(source.connector === 'disk' && source.connectionId === THIS_PC_ID ? { connector: 'disk' as ConnectorId } : {}),
        },
        items: parsed.items,
    };
}
