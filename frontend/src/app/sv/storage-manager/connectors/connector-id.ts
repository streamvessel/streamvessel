/** An id is declared before its connector exists, so the work that adds one adds only
 *  that. Nothing here says which ids are wired: the registry does. */
export type ConnectionConnectorId = 's3' | 'drive' | 'github' | 'webdav' | 'zoom' | 'webex'
    | 'azure' | 'disk';

/** Every connector the registry may hold: the kinds a connection can be, plus `public`, the
 *  read-only reader behind a public link's page, which no saved connection ever is. */
export type ConnectorId = ConnectionConnectorId | 'public';

export const DEFAULT_CONNECTOR: ConnectionConnectorId = 's3';
