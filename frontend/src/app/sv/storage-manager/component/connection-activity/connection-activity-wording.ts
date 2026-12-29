import { baseName } from '../../common/file-types';
import { ConnectionActivityEntry } from '../../service/dto/connection-activity';
import { NULL_VERSION_ID } from '../../service/dto/object-version';
import { shortVersionId, versionMoment } from '../../file-actions/version-history/version-history-model';

/** Who did it: "You", or the recipient's name, else their email. */
export function actorLabel(entry: ConnectionActivityEntry): string {
    if (entry.actorKind === 'OWNER') return 'You';
    return entry.actorName || entry.actorEmail || 'A removed account';
}

/** The recipient's email under their name, when both are known and differ. */
export function actorDetail(entry: ConnectionActivityEntry): string {
    if (entry.actorKind === 'OWNER' || !entry.actorName || !entry.actorEmail) return '';
    return entry.actorEmail === entry.actorName ? '' : entry.actorEmail;
}

/** "through Claude" when an AI app did it with a key; empty on the web. */
export function channelLabel(entry: ConnectionActivityEntry): string {
    if (entry.channel !== 'MCP') return '';
    return entry.tokenName ? `through ${entry.tokenName}` : 'through an AI app';
}

/** What was done, in a sentence. */
export function activitySentence(entry: ConnectionActivityEntry): string {
    const file = fileName(entry.key);
    switch (entry.action) {
        case 'RESTORE':
            return entry.versionId || entry.versionLastModified
                ? `Restored ${file} to ${versionPhrase(entry)}`
                : `Restored ${file} to an older version`;
        case 'UNDELETE':
            return `Brought back ${file}`;
        case 'PURGE':
            return entry.versionId || entry.versionLastModified
                ? `Deleted ${versionPhrase(entry)} of ${file} for good`
                : `Deleted a version of ${file} for good`;
        case 'VERSIONING_TURNED_ON':
            return entry.bucket ? `Turned versioning on for ${entry.bucket}` : 'Turned versioning on';
        case 'VERSIONING_SUSPENDED':
            return entry.bucket ? `Suspended versioning for ${entry.bucket}` : 'Suspended versioning';
        case 'SHARE_HISTORY_CHANGED': {
            const who = entry.recipientEmail || 'a recipient';
            const where = sharePlace(entry);
            switch (entry.history) {
                case 'NONE': return `Stopped ${who} seeing old versions ${where}`;
                case 'SEE': return `Let ${who} see old versions ${where}`;
                case 'PURGE': return `Let ${who} see old versions and delete them for good ${where}`;
                default: return `Changed what ${who} can do with old versions ${where}`;
            }
        }
        default:
            return 'Changed something on this connection';
    }
}

/** The file's full place and, under a dated version, its short id: the line under the sentence. */
export function activityDetail(entry: ConnectionActivityEntry): string {
    return detailLine(entry, shortVersionId);
}

/** The line's hover text: the same, with the version's whole id. */
export function activityDetailTitle(entry: ConnectionActivityEntry): string {
    return detailLine(entry, id => id);
}

/** The place, then the version's id as `showId` writes it; the id only where the sentence names a date. */
function detailLine(entry: ConnectionActivityEntry, showId: (id: string) => string): string {
    if (entry.action === 'SHARE_HISTORY_CHANGED' || !entry.key) return '';
    const place = entry.bucket ? `${entry.bucket}/${entry.key}` : entry.key;
    const id = namedVersionId(entry);
    return id && entry.versionLastModified ? `${place} · version ${showId(id)}` : place;
}

/** The outcome, when it is not plain success, with what it means and what the owner can check. */
export function outcomeTag(entry: ConnectionActivityEntry): { label: string; severity: 'danger' | 'warn'; hint: string } | null {
    switch (entry.outcome) {
        case 'FAILED':
            return { label: 'Failed', severity: 'danger', hint: 'The storage refused it, so nothing changed.' };
        case 'ATTEMPTED':
            return {
                label: 'Outcome unknown',
                severity: 'warn',
                hint: entry.action === 'PURGE'
                    ? 'It was sent to the storage, but no answer came back, so the version may still be there. '
                        + 'Open the file\'s version history to check.'
                    : 'It was sent to the storage, but no answer came back, so it may not have happened.',
            };
        default:
            return null;
    }
}

/**
 * "the Dec 20, 2026, 8:00:00 AM version", as the history dialog names it; by its short id where
 * the row kept no date (a delete marker, or a row from before dates were kept).
 */
function versionPhrase(entry: ConnectionActivityEntry): string {
    const moment = versionMoment({ lastModified: entry.versionLastModified });
    const unversioned = entry.versionId === NULL_VERSION_ID;
    if (moment) return unversioned ? `the ${moment} version, written while versioning was off` : `the ${moment} version`;
    if (unversioned) return 'the version written while versioning was off';
    return `version ${shortVersionId(entry.versionId ?? '')}`;
}

/** The id worth showing: S3's "null" id names nothing the owner could look up. */
function namedVersionId(entry: ConnectionActivityEntry): string {
    return entry.versionId && entry.versionId !== NULL_VERSION_ID ? entry.versionId : '';
}

/** The last part of a key: "notes.txt" for "docs/notes.txt", "photos" for "photos/". */
function fileName(key: string | undefined): string {
    return key ? baseName(key) : 'a file';
}

/** "in bucket/folder/", "in bucket", or "on the whole connection" when the share has no bucket. */
function sharePlace(entry: ConnectionActivityEntry): string {
    if (!entry.bucket) return 'on the whole connection';
    return `in ${entry.key ? `${entry.bucket}/${entry.key}` : entry.bucket}`;
}
