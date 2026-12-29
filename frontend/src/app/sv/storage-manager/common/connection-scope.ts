import type { HistoryAccess } from './history-access';
import { ProviderId } from '@stream-vessel/s3-endpoint-kit';
import { ConnectorId } from '../connectors/connector-id';
import { PlacePermission } from './access-level';
import { VersionRef } from '../service/dto/object-version';

/** Which storage something refers to. The root alone is not an identity — two connections can expose the same bucket name. */
export interface StorageRef {
    connectionId: string;
    rootId: string;
    rootPrefix?: string;
}

/**
 * Where an operation acts, and what the caller may do once there. Results and change
 * events carry a bare StorageRef instead: matching one to a view needs identity only.
 */
export interface ConnectionScope extends StorageRef {
    /** Absent means 's3'. */
    connector?: ConnectorId;
    /**
     * The connection maximum: the level every gate that resolves nothing of its own falls
     * back to. Undefined is unrestricted — see canWrite. Wider than AccessLevel because a
     * share is never NONE but a read-only connector's ceiling is. Client-only: scopeParams
     * keeps it off the wire.
     */
    permission?: PlacePermission;
    /** True only for a connection this user owns, on a target where sharing exists. */
    canManageAccess?: boolean;
    /** The connection's record is on the user's account, owned or shared with them, not on this
     *  device: what AI apps need, since they reach storage through the account. Client-only. */
    accountConnection?: boolean;
    /** Who shared this connection with the user; absent for their own. Client-only. */
    ownerEmail?: string;
    /** The user owns this connection: a device record, or an account one not shared with them.
     *  Absent is not owned. Client-only. */
    ownsConnection?: boolean;
    /** On a connection shared with the user, the most history they hold anywhere on it; a row's
     *  own `ExplorerItem.history` says more. Absent for an owner and from an older backend. Client-only. */
    history?: HistoryAccess;
    /** The S3 provider, for naming it in an error. Client-only, like `permission`. */
    provider?: ProviderId;
    /** The user may edit this connection, and its bucket path names this root: editing it is how to change the root. Client-only. */
    editableScope?: boolean;
    /** The user may edit this S3 connection, whatever its bucket path. Client-only. */
    editableConnection?: boolean;
    /**
     * What to call the root where its id is no name: a Google Drive folder's id is an opaque
     * token, and titles and toasts would otherwise show it. Absent, the root is called by its
     * id (or its scope folder). Client-only.
     */
    rootName?: string;
    /**
     * One file shown at an older version: what the viewer opens from Version history. The registry
     * then hands out the connector read-only for that file (`atVersion`), so every read the viewer
     * makes gets the version and nothing can be saved over it. Client-only; `storageRef` drops it.
     */
    version?: ShownVersion;
}

/** An older version of one file, and how to name it on screen ("Version from 21 Dec 2026, 10:40"). */
export interface ShownVersion extends VersionRef {
    label: string;
}

/** Narrow a scope to identity alone, for stamping a result or a change event. */
export function storageRef(sd: ConnectionScope): StorageRef {
    return { connectionId: sd.connectionId, rootId: sd.rootId, rootPrefix: sd.rootPrefix };
}

/**
 * The scope prefix in the one spelling the rest of the app is written against:
 * empty, or terminated by '/'. Nothing upstream guarantees it — only the connection
 * form normalizes what it saves, while importing a connections JSON persists
 * `bucketPath` verbatim.
 */
export function scopeRoot(ref: StorageRef): string {
    const root = ref?.rootPrefix ?? '';
    return !root || root.endsWith('/') ? root : root + '/';
}

export function toAbsoluteKey(ref: StorageRef, relativeKey: string): string {
    const root = scopeRoot(ref);
    // Not `root + relativeKey`: concatenating onto '' turns a nullish key into 'undefined'.
    return root ? root + relativeKey : relativeKey;
}

/**
 * Inverse of toAbsoluteKey: strips a scoped connection's rootPrefix so an
 * absolute key from a listing can be compared against, or stored in, the
 * scope-relative structures the views work in.
 */
export function toRelativeKey(ref: StorageRef, absoluteKey: string): string {
    const root = scopeRoot(ref);
    return root && absoluteKey.startsWith(root) ? absoluteKey.slice(root.length) : absoluteKey;
}

export function sameStorage(a: StorageRef | null | undefined, b: StorageRef | null | undefined): boolean {
    return !!a && !!b && a.connectionId === b.connectionId && a.rootId === b.rootId;
}

/** A map key for one storage, as `sameStorage` has it: change the two together. */
export function storageKey(ref: StorageRef): string {
    return JSON.stringify([ref.connectionId, ref.rootId]);
}

/** A map key for one storage and scope, as `sameScopedStorage` has it: change the two together. */
export function scopedStorageKey(ref: StorageRef): string {
    return JSON.stringify([ref.connectionId, ref.rootId, scopeRoot(ref)]);
}

/**
 * Same storage AND same scope. Relative keys held against one scope name different
 * objects under another, so anything comparing them needs this, not sameStorage —
 * which stays scope-blind for the absolute-key paths that rely on it.
 */
export function sameScopedStorage(a: StorageRef | null | undefined, b: StorageRef | null | undefined): boolean {
    return sameStorage(a, b) && scopeRoot(a!) === scopeRoot(b!);
}

/** A result payload plus the storage it happened in. */
export type WithStorage<T> = T & { storage: StorageRef };

/** Whether the connection's record is on the user's account, not on this device. Either flag says so:
 *  a workspace saved before `accountConnection` existed carries only the other. */
export function onAccount(scope: Pick<ConnectionScope, 'canManageAccess' | 'accountConnection'>): boolean {
    return !!scope.canManageAccess || !!scope.accountConnection;
}
