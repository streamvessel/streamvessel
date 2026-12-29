import type { S3Connection } from './S3Connection';
import { ConnectorId, DEFAULT_CONNECTOR } from '../../connectors/connector-id';
import { AccessLevel, SharedScope } from './connection-share';
import type { HistoryAccess } from '../../common/history-access';
import type { WebDavProviderId } from '../../connectors/webdav/webdav-providers';

export enum ConnectionTypeEnum {
    local = 'local',
    cloud = 'cloud',
}

export type ConnectionType = ConnectionTypeEnum.local | ConnectionTypeEnum.cloud;

export interface ConnectionBase {
    connectionId?: string;
    connectionName: string;
    /** Absent means 's3' — every connection stored before connectors existed. */
    connector?: ConnectorId;
    /** Where the record lives: local store or backend. Orthogonal to `connector`. */
    type?: ConnectionType;
    // The three below are response-only, from GET /api/s3/connections; absent on a device-stored connection.
    /** False when the connection belongs to someone else and was shared with the caller. */
    owned?: boolean;
    ownerEmail?: string;
    /** The highest level held anywhere on the connection. FULL for an owner.
     *  Never the basis of an access decision. */
    permission?: AccessLevel;
    /** On a connection shared with the caller, the most history held anywhere on it. Absent for
     *  an owner, and from a backend older than shared history. Never the basis of an access decision. */
    history?: HistoryAccess;
}

export interface DriveConnection extends ConnectionBase {
    connector: 'drive';
    /** Signed-in account, for display. Never the basis of an access decision. */
    account: string;
    /** Folder ids the user granted through the Picker. Grows while the connection is live. */
    grantedRootIds: string[];
}

/** Holds no token and no repository list. Both omissions are deliberate. */
export interface GitHubConnection extends ConnectionBase {
    connector: 'github';
    /** Signed-in login, for display. Never the basis of an access decision. */
    account: string;
}

/** Holds no password. The secret lives beside the record, under TOKEN_PREFIX. */
export interface WebDavConnection extends ConnectionBase {
    connector: 'webdav';
    /** Base collection URL: scheme, host, optional port and path. No trailing slash. */
    baseUrl: string;
    username: string;
    /** Detected at creation and user-overridable. A default, never an access decision. */
    provider: WebDavProviderId;
}

export type AzureBlobAuth = 'sas' | 'key';

/** Never holds the secret: that is in `AzureSecretStore` on this device, or on the backend. */
export interface AzureBlobConnection extends ConnectionBase {
    connector: 'azure';
    accountName: string;
    /** The Blob service URL, no trailing slash. Azurite's carries the account in its path. */
    endpoint: string;
    /** The one container this connection shows, where it shows one: a container SAS needs it. */
    container?: string;
    /** Absent on an account connection: the backend does not say which kind it holds. */
    auth?: AzureBlobAuth;
    /** As on `S3Connection`: what an account connection reaches, and the scopes of one shared with the caller. */
    bucketPath?: string;
    scopes?: SharedScope[];
    /** Account connections only: the backend may add the app's CORS rule to the storage account. */
    corsAllowed?: boolean;
}

/**
 * This PC: the computer's own disk, on the desktop app. Built in, never stored: the listing adds it
 * (`thisPcConnection`), and nothing edits or deletes it.
 */
export interface DiskConnection extends ConnectionBase {
    connector: 'disk';
    builtIn: true;
}

/** How a recordings connection (Zoom, Webex) was granted: the user's own, or the whole company's. */
export type RecordingGrantKind = 'personal' | 'company';

/** The connectors whose rows are a provider's cloud recordings, behind a backend-held grant. */
export type RecordingsConnectorId = 'zoom' | 'webex';

/** An account connection: the backend holds the provider's tokens, and none of them reaches here. */
export interface RecordingsConnection extends ConnectionBase {
    connector: RecordingsConnectorId;
    /** The provider account's email, for display. Never the basis of an access decision. */
    account: string;
    /** Absent once the provider deauthorized the app: the backend deleted the grant along with its tokens. */
    grantKind?: RecordingGrantKind;
    /**
     * 'revoked' once the provider refused the grant: every call answers 409 until it is signed in
     * again. Absent after a deauthorization, which is revoked too: read it through `recordingsRevoked`.
     */
    grantStatus?: 'active' | 'revoked';
}

export interface ZoomConnection extends RecordingsConnection {
    connector: 'zoom';
}

export interface WebexConnection extends RecordingsConnection {
    connector: 'webex';
}

/** Whether a recordings connection needs signing in again: anything but a grant the backend calls active. */
export function recordingsRevoked(c: RecordingsConnection): boolean {
    return c.grantStatus !== 'active';
}

export type Connection = S3Connection | DriveConnection | GitHubConnection | WebDavConnection | ZoomConnection
    | WebexConnection | AzureBlobConnection | DiskConnection;

/** A connection the app supplies rather than the user: This PC. Not counted as the user's storage. */
export function isBuiltIn(c: Connection): boolean {
    return (c as Partial<DiskConnection>).builtIn === true;
}

/** The connections the user added or was given, without the built-in ones. */
export function userConnections<C extends Connection>(connections: readonly C[]): C[] {
    return connections.filter(c => !isBuiltIn(c));
}

export function isS3Connection(c: Connection): c is S3Connection {
    return (c.connector ?? DEFAULT_CONNECTOR) === 's3';
}

/** The kinds the backend reads for someone else: S3 and Azure Blob Storage. */
export function isObjectStorage(c: Connection): c is S3Connection | AzureBlobConnection {
    return isS3Connection(c) || isAzureBlobConnection(c);
}

/** Can be handed to someone else: a grant is a record on the account, so only an object storage the
 *  caller owns there. Not `type !== local`: a device record saved before `type` existed has none. */
export function isShareableConnection(c: Connection): c is S3Connection | AzureBlobConnection {
    return isObjectStorage(c) && c.owned !== false && c.type === ConnectionTypeEnum.cloud;
}

export function isWebDavConnection(c: Connection): c is WebDavConnection {
    return c.connector === 'webdav';
}

export function isAzureBlobConnection(c: Connection): c is AzureBlobConnection {
    return c.connector === 'azure';
}

export function isZoomConnection(c: Connection): c is ZoomConnection {
    return c.connector === 'zoom';
}

export function isWebexConnection(c: Connection): c is WebexConnection {
    return c.connector === 'webex';
}

export function isRecordingsConnection(c: Connection): c is ZoomConnection | WebexConnection {
    return isRecordingsConnector(c.connector);
}

export function isRecordingsConnector(connector: string | undefined): connector is RecordingsConnectorId {
    return connector === 'zoom' || connector === 'webex';
}
