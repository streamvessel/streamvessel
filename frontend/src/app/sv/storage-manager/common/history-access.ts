import { ConnectorId, DEFAULT_CONNECTOR } from '../connectors/connector-id';

/** What a share lets its recipient do with a file's old versions and deleted files, as the server sends it:
 *  nothing, see them (and restore where the level writes), or also delete versions for good. */
export type HistoryAccess = 'NONE' | 'SEE' | 'PURGE';

/** Whether a connection's files can have old versions here: S3's and Azure's. */
export function keepsHistory(connector: ConnectorId | undefined): boolean {
    return (connector ?? DEFAULT_CONNECTOR) === DEFAULT_CONNECTOR || connector === 'azure';
}
