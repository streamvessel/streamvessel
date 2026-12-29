import { ConnectorId, DEFAULT_CONNECTOR } from '../connectors/connector-id';

/** What a share lets its recipient do with a file's old versions and deleted files, as the server sends it:
 *  nothing, see them (and restore where the level writes), or also delete versions for good. */
export type HistoryAccess = 'NONE' | 'SEE' | 'PURGE';

/** Only S3 connections keep old versions here. */
export function keepsHistory(connector: ConnectorId | undefined): boolean {
    return (connector ?? DEFAULT_CONNECTOR) === DEFAULT_CONNECTOR;
}
