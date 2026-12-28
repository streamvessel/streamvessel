import { OldVersionExpiry, versioningOn } from '../api/assistant-api.types';
import { DEFAULT_OLD_VERSION_DAYS } from '../../versioning-requests/versioning-requests.service';
import { ChangePlace, ConfirmChangeArgs, filesCount } from './confirm-change';

/** The words and rules of "Don't ask again": which buckets it covers, and what it offers when versioning is off. */

/** "Delete these 8 files": what the consent button does as well as storing the consent. */
function doingThese(args: ConfirmChangeArgs): string {
    const verb = { CREATE: 'Copy', DELETE: 'Delete', MOVE: 'Move', OVERWRITE: 'Replace', SET_METADATA: 'Change',
        SET_STORAGE_CLASS: 'Change', ABORT_UPLOADS: 'Discard' }[args.action];
    const noun = args.action === 'ABORT_UPLOADS' ? 'upload' : 'file';
    if (args.objects === 1) return `${verb} this ${noun}`;
    return `${verb} these ${args.objects === null ? `${noun}s` : filesCount(args.objects, noun)}`;
}

/** The bucket names the consent covers: "media", or "media and backup". */
export function bucketNames(places: ChangePlace[]): string {
    return places.map(place => place.bucket).join(' and ');
}

/** The red button: it carries out the change, so it says so. */
export function consentLabel(args: ConfirmChangeArgs): string {
    return `${doingThese(args)}, and don't ask again in ${bucketNames(consentPlaces(args))}`;
}

export function turnOnLabel(args: ConfirmChangeArgs): string {
    return `Turn on versioning, then ${doingThese(args).split(' ')[0].toLowerCase()}`;
}

export function allowAlwaysLabel(args: ConfirmChangeArgs): string {
    return `Allow, and stop asking for changes in ${bucketNames(consentPlaces(args))} (up to 1,000 files at a time)`;
}

/**
 * The buckets "Don't ask again" covers: a move's two (the source loses files), an overwrite's
 * destination, otherwise the bucket that changes.
 */
export function consentPlaces(args: ConfirmChangeArgs): ChangePlace[] {
    const places = args.action === 'MOVE' && args.destination ? [args.connection, args.destination]
        : [args.destination ?? args.connection];
    return places.filter((place, i) => places.findIndex(p => p.connectionId === place.connectionId && p.bucket === place.bucket) === i);
}

/** The one bucket the change alters; null for a move between buckets, which offers no versioning step. */
export function changedPlace(args: ConfirmChangeArgs): ChangePlace | null {
    const places = consentPlaces(args);
    return places.length === 1 ? places[0] : null;
}

/**
 * What "Don't ask again" offers when versioning is off:
 * - `stored`: versioning is on, consent is stored at once;
 * - `turn-on`: the user owns a connection over the whole bucket: turn versioning on, then consent;
 * - `shared`: a connection shared with the user: consent under the warning, and ask the owner where offered;
 * - `unsupported`: the storage has no versioning: consent under the warning;
 * - `unknown`: the server could not read the bucket's versioning: consent under the warning, nothing to turn on or ask;
 * - `two-buckets`: the change alters two buckets: consent under the warning, no versioning offer;
 * - `scoped`: the user's connection covers a prefix: versioning would change the whole bucket, so the text to pass on, and consent under the warning.
 *
 * `owned` null (unknown): the card's owner fields tell a share apart.
 */
export type ConsentPath = 'stored' | 'turn-on' | 'shared' | 'unsupported' | 'unknown' | 'two-buckets' | 'scoped';

export function consentPath(args: ConfirmChangeArgs, owned: boolean | null = null): ConsentPath {
    if (versioningOn(args.versioning)) return 'stored';
    if (!changedPlace(args)) return 'two-buckets';
    if (args.versioning === 'NOT_SUPPORTED') return 'unsupported';
    if (args.versioning === 'UNKNOWN') return 'unknown';
    if (args.canTurnOnVersioning) return 'turn-on';
    return isShared(args, owned) ? 'shared' : 'scoped';
}

/**
 * Someone else's bucket: the user does not own the connection (`owned`, from their own list), or,
 * while that is unknown, the server names an owner or offers to ask one.
 */
export function isShared(args: ConfirmChangeArgs, owned: boolean | null): boolean {
    return owned === null ? !!(args.owner || args.canAskOwner) : !owned;
}

/** The owner as a sentence names them. */
export function ownerName(args: ConfirmChangeArgs): string {
    return args.owner || 'the owner';
}

/**
 * The warning above the consent button when versioning will not keep earlier versions. Someone
 * else's bucket names its owner, whichever path led here: a shared bucket without versioning is
 * still the owner's loss. Not a change across two buckets, which may have two owners.
 */
export function consentWarning(args: ConfirmChangeArgs, path: ConsentPath, shared: boolean): string {
    const buckets = bucketNames(consentPlaces(args));
    if (path === 'unknown') return `Versioning in ${buckets} could not be checked: treat changes there as permanent.`;
    return shared && path !== 'two-buckets'
        ? `Deleted or replaced files are gone for ${ownerName(args)} and everyone using ${buckets}.`
        : `Changes in ${buckets} cannot be undone.`;
}

/** Said after versioning was turned on from a card; null when old versions expire as asked. */
export function oldVersionsNote(expiry: OldVersionExpiry | undefined): string | null {
    if (expiry === 'KEPT_UNTIL_DELETED' || expiry === 'NOT_SUPPORTED') {
        return 'Versioning is on. This storage cannot remove old versions by itself: they are kept until deleted.';
    }
    if (expiry === 'FAILED') {
        return 'Versioning is on, but the rule that removes old versions could not be added: they are kept until deleted.';
    }
    return null;
}

export function versioningRequestText(place: ChangePlace): string {
    return `Please turn on versioning for the bucket "${place.bucket}", so that files changed or deleted there `
        + `keep their earlier versions. Old versions can be removed automatically after ${DEFAULT_OLD_VERSION_DAYS} days.`;
}
