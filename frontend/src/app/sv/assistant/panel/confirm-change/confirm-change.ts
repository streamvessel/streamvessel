import { z } from 'zod';
import { formatBytes } from '../../../storage-manager/common/format-bytes';
import { CardVersioning, versioningOn } from '../api/assistant-api.types';
import { folderDisplayName } from '../../../storage-manager/common/archive/archive-path';
import { commonFolder, PlacePart, placeLink, prefixLink } from '../places/place';

const PLACE = z.object({ connectionId: z.string(), connectionName: z.string(), bucket: z.string() });

/** `confirm_change`'s arguments (`backend/docs/openapi/assistant.json`, `ConfirmChangeArgs`). */
export const CONFIRM_CHANGE_ARGS = z.object({
    confirmationId: z.string(),
    /** The write it asks about: its own tool call, which runs (or is refused) once the card is settled. */
    toolCallId: z.string().optional(),
    action: z.enum(['CREATE', 'OVERWRITE', 'MOVE', 'DELETE', 'SET_METADATA', 'SET_STORAGE_CLASS', 'ABORT_UPLOADS']),
    connection: PLACE,
    destination: PLACE.nullable().optional(),
    /** A folder's copy or move target; "" is the bucket's root. */
    destinationPrefix: z.string().nullable().optional(),
    /** A single file's copy or move target. */
    destinationKey: z.string().nullable().optional(),
    /** The storage class a SET_STORAGE_CLASS change asks for, as the model spelled it. */
    storageClass: z.string().nullable().optional(),
    /**
     * On an overwriting copy or move: how many files the destination folder already holds (not
     * how many are replaced), or 1 for a file that exists. Null when unknown.
     */
    objectsAtDestination: z.number().nullable().optional(),
    keys: z.array(z.string()).optional(),
    prefix: z.string().nullable().optional(),
    /** Null when the server cannot count them in time. */
    objects: z.number().nullable(),
    bytes: z.number().nullable().optional(),
    /** A value this build does not know reads as UNKNOWN, so a newer server never leaves a card unshown. */
    versioning: z.enum(['ON', 'SUSPENDED', 'NEVER_ON', 'NOT_SUPPORTED', 'UNKNOWN']).catch('UNKNOWN'),
    /** Whether the change replaces files that exist where it writes. */
    overwrites: z.boolean(),
    canStoreConsent: z.boolean(),
    canTurnOnVersioning: z.boolean(),
    canAskOwner: z.boolean(),
    owner: z.string().nullable().optional(),
});

export type ConfirmChangeArgs = z.infer<typeof CONFIRM_CHANGE_ARGS>;
export type ChangePlace = z.infer<typeof PLACE>;

/** The answer, the tool message's content. Consent is stored by its own call, never by this. */
export interface ConfirmChangeResult {
    confirmationId: string;
    /** NO_ANSWER is the server's, for a card the user moved on from. */
    decision: 'ALLOW' | 'DENY' | 'NO_ANSWER';
}

export function filesCount(count: number, noun = 'file'): string {
    return count === 1 ? `1 ${noun}` : `${count.toLocaleString()} ${noun}s`;
}

export function files(count: number | null, noun = 'file'): string {
    return count === null ? `the ${noun}s` : filesCount(count, noun);
}

/** A copy is a CREATE with a destination. */
export function changeTitle(args: ConfirmChangeArgs): string {
    const count = files(args.objects);
    switch (args.action) {
        case 'CREATE':
            return args.destination ? `Copy ${count} to ${args.destination.bucket}?` : `Write ${files(args.objects, 'new file')}?`;
        case 'DELETE': return `Delete ${count}?`;
        case 'MOVE': return `Move ${count}?`;
        case 'OVERWRITE': return `Replace ${count} that already exist?`;
        case 'SET_METADATA': return `Change the metadata of ${count}?`;
        case 'SET_STORAGE_CLASS':
            return args.storageClass ? `Change the storage class of ${count} to ${args.storageClass}?` : `Change the storage class of ${count}?`;
        case 'ABORT_UPLOADS': return `Discard ${files(args.objects, 'unfinished upload')}?`;
    }
}

function bucketParts(place: ChangePlace): PlacePart[] {
    return [`${place.connectionName} › `, placeLink(place, '')];
}

/**
 * Where the change happens, its buckets and folders as links: one place when the bucket stays the
 * same, the folder or file a copy or move writes to, and whose bucket it is when it is shared.
 */
export function whereParts(args: ConfirmChangeArgs, sharedBy: string | null = null): PlacePart[] {
    const from = args.connection;
    const to = args.destination;
    const sameBucket = !to || (to.connectionId === from.connectionId && to.bucket === from.bucket);
    const parts: PlacePart[] = sameBucket ? ['In ', ...bucketParts(from)] : ['From ', ...bucketParts(from), ' to ', ...bucketParts(to)];
    if (to && args.destinationKey) {
        parts.push(', as ', placeLink(to, args.destinationKey));
    } else if (to && args.destinationPrefix) {
        parts.push(', into ', prefixLink(to, args.destinationPrefix));
    } else if (to && args.destinationPrefix === '' && sameBucket) {
        parts.push(', into the bucket\'s top folder');
    }
    if (sharedBy) parts.push(`, shared with you by ${sharedBy}`);
    return parts;
}

/** "The folder old-logs (12 files · 576 kB)", the folder a link. */
export function folderParts(args: ConfirmChangeArgs): PlacePart[] | null {
    if (!args.prefix) return null;
    const facts = [args.objects === null ? null : filesCount(args.objects), changeSize(args)].filter(Boolean).join(' · ');
    return ['The folder ', prefixLink(args.connection, args.prefix, folderDisplayName(args.prefix)), facts ? ` (${facts})` : ''];
}

/** The keys a card lists, each a link to its file's folder. */
export function keyLinks(args: ConfirmChangeArgs): PlacePart[] {
    return (args.keys ?? []).map(key => placeLink(args.connection, key));
}

/** The place an answered card leads to: where the files went, else the folder they were in. */
export function resultPlace(args: ConfirmChangeArgs): PlacePart | null {
    const to = args.destination;
    if (to && args.destinationKey) return placeLink(to, args.destinationKey);
    if (to && args.destinationPrefix != null) return args.destinationPrefix ? prefixLink(to, args.destinationPrefix) : placeLink(to, '', to.bucket);
    if (args.prefix) return prefixLink(args.connection, args.prefix);
    if (!args.keys?.length) return null;
    const folder = commonFolder(args.keys);
    return placeLink(args.connection, folder, folder || args.connection.bucket);
}

export function changeSize(args: ConfirmChangeArgs): string | null {
    return typeof args.bytes === 'number' ? formatBytes(args.bytes) : null;
}

/** The count and size under a list of keys; a folder says them in its own line. */
export function listFacts(args: ConfirmChangeArgs): string | null {
    if (args.prefix) return null;
    const size = changeSize(args);
    return size ? `${files(args.objects)} · ${size} in all` : null;
}

export function overwritesLine(args: ConfirmChangeArgs): string | null {
    if (!args.overwrites || args.action === 'OVERWRITE') return null;
    const held = args.objectsAtDestination;
    if (args.destinationKey && held === 1) return `${args.destinationKey} already exists and will be replaced.`;
    if (args.destinationPrefix && typeof held === 'number' && held > 0) {
        return `${args.destinationPrefix} already holds ${filesCount(held)}; files with the same names will be replaced.`;
    }
    const where = args.destinationPrefix ? `in ${args.destinationPrefix}` : args.destination ? `in ${args.destination.bucket}` : 'there';
    return `Files with the same names ${where} will be replaced.`;
}

/** Keys the card does not list: the server lists at most 20. */
export function unlisted(args: ConfirmChangeArgs): number {
    return args.prefix || args.objects === null ? 0 : Math.max(0, args.objects - (args.keys?.length ?? 0));
}

/** What the card says about undoing the change: a creation replaces nothing. */
export function undoLine(args: ConfirmChangeArgs): string {
    return args.action === 'CREATE' ? 'Only new files: nothing that exists changes.' : versioningLine(args.versioning);
}

export const VERSIONING_RECOVERY = 'earlier versions are kept in the bucket (restore them from your storage provider\'s console)';

function versioningLine(versioning: CardVersioning): string {
    if (versioningOn(versioning)) return `Versioning is on: ${VERSIONING_RECOVERY}.`;
    if (versioning === 'NOT_SUPPORTED') return 'This storage has no versioning: the change cannot be undone.';
    if (versioning === 'UNKNOWN') return 'Couldn\'t check this bucket\'s versioning: treat the change as permanent.';
    return 'Versioning is off: the change cannot be undone.';
}

/**
 * The card's arguments with what the web app knows of the storage: a provider documented to have no
 * versioning (`providerLacksVersioning`), or a turn-on it answered `VersioningNotSupported`, reads
 * as NOT_SUPPORTED where the server read it as off or could not read it. Never over ON or SUSPENDED: a
 * storage that answers those has versioning.
 */
export function withStorageFacts(args: ConfirmChangeArgs, lacksVersioning: boolean): ConfirmChangeArgs {
    const overridable = args.versioning === 'NEVER_ON' || args.versioning === 'UNKNOWN';
    return lacksVersioning && overridable ? { ...args, versioning: 'NOT_SUPPORTED', canTurnOnVersioning: false, canAskOwner: false } : args;
}
