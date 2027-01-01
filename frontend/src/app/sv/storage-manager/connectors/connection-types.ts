import { FeaturesService } from '../../../service/features.service';
import { githubVisibility } from '../../../service/github-enabled';
import { accountOfferable } from '../../../service/login-availability';
import { localOnlyClient } from '../../../service/target';
import { ServerFeature, ServerFeatures, Visibility } from '../../../service/server-config/server-features.service';
import { Connection, ConnectionTypeEnum, isBuiltIn } from '../service/dto/connection';
import { ConnectionConnectorId, ConnectorId, DEFAULT_CONNECTOR } from './connector-id';
import { isFederated } from '../common/federated-connection';
import { diskRootLabel } from './disk/disk-ids';

export interface ConnectionTypeInfo<C extends Connection> {
    label: string;
    /** The short name on a row's type tag. */
    tag: string;
    blurb: string;
    setup: 'form' | 'sign-in';
    /** Where it can be saved. Empty means the Add picker never offers it. */
    places: readonly ConnectionTypeEnum[];
    /** Whether the Add picker shows its tile, names it on its "More coming" line, or leaves it out. */
    offered(server: ServerFeatures): Visibility;
    /** The server switch its connections depend on, for the kinds a server can turn off. */
    serverFeature?: ServerFeature;
    endpoint(c: C): string;
    account(c: C): string;
    editable: boolean;
    reauthorizes: boolean;
    maintenance: boolean;
    /** Where its Delete moves things, where that is not "the <label> trash" ('the Webex recycle bin'). */
    trashName?: string;
    /** A root's name on screen, where it is not the root's id (This PC's `home` is Home). */
    rootLabel?(rootId: string): string;
    /** Its roots are folders, drawn as one, not buckets. */
    rootsAreFolders?: boolean;
    /** The toolbar's primary control, where "Upload" is the wrong word (This PC is Add files). */
    addFilesLabel?: string;
}

type ConnectionOf<K extends ConnectionConnectorId> = Extract<Connection, { connector?: K }>;

const DEVICE = [ConnectionTypeEnum.local];

export const CONNECTION_TYPES: { [K in ConnectionConnectorId]: ConnectionTypeInfo<ConnectionOf<K>> } = {
    s3: {
        label: 'S3-compatible storage', tag: 'S3',
        blurb: 'AWS S3 or any S3 endpoint, with keys you enter.',
        setup: 'form', places: [ConnectionTypeEnum.local, ConnectionTypeEnum.cloud],
        offered: () => 'shown',
        endpoint: c => c.serviceEndpoint,
        account: c => c.accessKey,
        editable: true, reauthorizes: false, maintenance: true,
    },
    webdav: {
        label: 'WebDAV', tag: 'WebDAV',
        blurb: 'Nextcloud, ownCloud, a NAS: any server that speaks WebDAV.',
        setup: 'form', places: DEVICE,
        offered: server => server.buildVisibility('WEBDAV'),
        endpoint: c => hostOf(c.baseUrl),
        account: c => c.username,
        // Typed, not signed in: the address and app password go stale and need Edit.
        editable: true, reauthorizes: false, maintenance: false,
    },
    azure: {
        label: 'Azure Blob Storage', tag: 'Azure',
        blurb: 'A storage account\'s containers, with a SAS token or the account key.',
        setup: 'form', places: [ConnectionTypeEnum.local, ConnectionTypeEnum.cloud],
        offered: server => server.buildVisibility('AZURE_BLOB'),
        endpoint: c => hostOf(c.endpoint),
        account: c => c.accountName,
        editable: true, reauthorizes: false, maintenance: false,
    },
    github: {
        label: 'GitHub', tag: 'GitHub',
        blurb: 'Browse the repositories you can reach, by signing in to GitHub.',
        setup: 'sign-in', places: DEVICE,
        offered: githubVisibility,
        endpoint: () => 'github.com',
        account: c => c.account,
        editable: false, reauthorizes: true, maintenance: false,
    },
    zoom: {
        label: 'Zoom', tag: 'Zoom',
        blurb: 'Recordings, transcripts and chats from your Zoom cloud.',
        // The backend holds the tokens: Zoom wants the client secret on every refresh.
        setup: 'sign-in', places: [ConnectionTypeEnum.cloud],
        offered: server => server.state('zoom'),
        serverFeature: 'zoom',
        endpoint: () => 'zoom.us',
        account: c => c.account,
        editable: false, reauthorizes: true, maintenance: false,
    },
    webex: {
        label: 'Webex', tag: 'Webex',
        blurb: 'Meeting recordings and transcripts from Webex.',
        // The backend holds the tokens, as for Zoom: the refresh needs the client secret.
        setup: 'sign-in', places: [ConnectionTypeEnum.cloud],
        offered: server => server.state('webex'),
        serverFeature: 'webex',
        endpoint: () => 'webex.com',
        account: c => c.account,
        editable: false, reauthorizes: true, maintenance: false,
        trashName: 'the Webex recycle bin',
    },
    disk: {
        label: 'This PC', tag: 'This PC', blurb: '',
        // Built in: the listing adds it, so the Add picker never offers it.
        setup: 'form', places: [],
        offered: () => 'hidden',
        endpoint: () => '',
        account: () => '',
        editable: false, reauthorizes: false, maintenance: false,
        // The word on screen is main's, by platform (`DiskConnector.trashName`); this the fallback.
        trashName: 'the Recycle Bin',
        rootLabel: diskRootLabel,
        rootsAreFolders: true,
        // Nothing goes up: the files are copied from this computer to a folder on it.
        addFilesLabel: 'Add files',
    },
    drive: {
        label: 'Google Drive', tag: 'Drive', blurb: '',
        setup: 'sign-in', places: [],
        offered: () => 'hidden',
        endpoint: () => 'Google Drive',
        account: c => c.account,
        editable: false, reauthorizes: false, maintenance: false,
    },
};

const UNKNOWN: ConnectionTypeInfo<Connection> = {
    label: '', tag: '', blurb: '', setup: 'form', places: [],
    offered: () => 'hidden',
    endpoint: () => '',
    account: () => '',
    editable: false, reauthorizes: false, maintenance: false,
};

/** Keyed on the record's own connector: each entry's methods read only its own kind of record. */
export function connectionTypeOf(c: Connection): ConnectionTypeInfo<Connection> {
    return (CONNECTION_TYPES[c.connector ?? DEFAULT_CONNECTOR] as ConnectionTypeInfo<Connection>) ?? UNKNOWN;
}

/**
 * The user may open this connection's edit dialog: its kind has one, it is theirs, and the storage
 * provider does not manage it (`isFederated`). A device record carries no owner and is theirs.
 */
export function canEditConnection(c: Connection): boolean {
    return connectionTypeOf(c).editable && canDeleteConnection(c);
}

/** The user may delete this connection: it is theirs and the storage provider does not manage it. */
export function canDeleteConnection(c: Connection): boolean {
    return c.owned !== false && !isFederated(c) && !isBuiltIn(c);
}

/** Delete's own name where it moves things to `trashName`: "Move to Recycle Bin", "Move 2 items to Zoom trash". */
export function moveToTrashLabel(trashName: string, what?: string): string {
    return `Move ${what ? `${what} ` : ''}to ${trashName.replace(/^the /, '')}`;
}

/**
 * Where a connector's Delete moves things, when it moves them to a trash: 'the Zoom trash'. A
 * connector no connection can be (`public`) has no type and gets 'the trash'.
 */
export function trashNameOf(connector: ConnectorId | undefined): string {
    const type = typeOf(connector);
    return type?.trashName ?? (type?.label ? `the ${type.label} trash` : 'the trash');
}

/** `connector`'s own word for its trash where it has one (This PC's, by platform), else its kind's. */
export function trashNameFor(connector: { readonly trashName?: string }, id: ConnectorId | undefined): string {
    return connector.trashName ?? trashNameOf(id);
}

/** The kinds the Add picker shows a tile for: a place to save one, and not left out by the build or the server. */
export function addableTypes(server: ServerFeatures): ConnectionConnectorId[] {
    return (Object.keys(CONNECTION_TYPES) as ConnectionConnectorId[])
        .filter(id => CONNECTION_TYPES[id].places.length > 0 && CONNECTION_TYPES[id].offered(server) !== 'hidden');
}

/**
 * Where this app saves a new connection: both places on a client that keeps connections on the
 * device and can sign in, otherwise the one it has.
 */
export function appPlaces(features: FeaturesService): ConnectionTypeEnum[] {
    if (accountOfferable(features)) {
        return [ConnectionTypeEnum.local, ConnectionTypeEnum.cloud];
    }
    return [localOnlyClient() ? ConnectionTypeEnum.local : ConnectionTypeEnum.cloud];
}

/** Where this connector can be saved, on an app that saves to `appPlaces`. */
export function placesFor(id: ConnectionConnectorId, appPlaces: readonly ConnectionTypeEnum[]): ConnectionTypeEnum[] {
    return CONNECTION_TYPES[id].places.filter(p => appPlaces.includes(p));
}

export function addable(id: ConnectionConnectorId, server: ServerFeatures,
                        appPlaces: readonly ConnectionTypeEnum[]): boolean {
    return CONNECTION_TYPES[id].offered(server) === 'shown' && placesFor(id, appPlaces).length > 0;
}

function hostOf(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return '';
    }
}

/** A connection whose kind the server switched off: listed and deletable, never opened. */
export function turnedOffOnServer(server: ServerFeatures, c: Connection): boolean {
    const feature = connectionTypeOf(c).serverFeature;
    return !!feature && server.switchedOff(feature);
}

/** The same, said by this session's answer: only that closes what is open, never a kept answer that may be stale. */
export function turnedOffOnServerNow(server: ServerFeatures, c: Connection): boolean {
    const feature = connectionTypeOf(c).serverFeature;
    return !!feature && server.switchedOffNow(feature);
}

function typeOf(connector: ConnectorId | undefined): ConnectionTypeInfo<Connection> | undefined {
    const id = connector ?? DEFAULT_CONNECTOR;
    return id in CONNECTION_TYPES ? CONNECTION_TYPES[id as ConnectionConnectorId] as ConnectionTypeInfo<Connection> : undefined;
}

/** A root's name on screen: its id, unless its type words it (This PC's `home` is Home). */
export function rootLabelOf(connector: ConnectorId | undefined, rootId: string): string {
    return typeOf(connector)?.rootLabel?.(rootId) ?? rootId;
}

/** The toolbar's primary control: Upload, unless the type words it (This PC's Add files). */
export function addFilesLabelOf(connector: ConnectorId | undefined): string {
    return typeOf(connector)?.addFilesLabel ?? 'Upload';
}

/** Whether a connector's roots are folders (This PC's), drawn as one rather than as a bucket. */
export function rootsAreFolders(connector: ConnectorId | undefined): boolean {
    return !!typeOf(connector)?.rootsAreFolders;
}
