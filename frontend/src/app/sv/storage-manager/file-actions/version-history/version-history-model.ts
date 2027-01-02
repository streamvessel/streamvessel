import { sameEtag } from '../../service/dto/etag';
import {
    BucketVersioningStatus, isArchivedClass, isCurrent, NULL_VERSION_ID, ObjectVersion,
} from '../../service/dto/object-version';
import { formatBytes } from '../../common/format-bytes';
import { toDate } from '../../common/compact-date';

/** One row of the timeline, as the dialog draws it. */
export interface HistoryRow {
    version: ObjectVersion;
    /** The day heading this row starts, when it is the first of its day: "Today", "Yesterday", "21 Oct 2026". */
    day?: string;
    /** "10:40", in the reader's locale. */
    time: string;
    /** "2 hours ago". */
    age: string;
    /** Why this row is unusual, when it is: "Restored from 21 Oct, 09:40", "Same content", "Glacier". */
    note?: string;
    /** "+1.2 KB" against the version below it. */
    sizeChange?: string;
    current: boolean;
}

const DAY = 24 * 60 * 60 * 1000;

/** A version's date and time to the second: "21 Oct 2026, 09:40:12". */
export function versionMoment(version: Pick<ObjectVersion, 'lastModified'>, locale?: string): string {
    const when = toDate(version.lastModified);
    return when ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(when) : '';
}

/** Azure's version ids are the time of the save in UTC, so its fraction tells two of one second apart. */
const TIME_ID = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)Z$/;

/** A version id short enough for a sentence: its first eight characters. */
export function shortVersionId(versionId: string): string {
    const time = TIME_ID.exec(versionId);
    if (time) { return time[1]; }
    return versionId.length > 9 ? `${versionId.slice(0, 8)}…` : versionId;
}

/**
 * What "this version" is called in a sentence: "the 21 Oct 2026, 09:40:12 version". Saves in the
 * same second read alike, so where another of `among` shares the second its short id is added:
 * "21 Oct 2026, 09:40:12 (3HL4kqtJ…)".
 */
export function versionName(version: ObjectVersion, among: readonly ObjectVersion[] = [], locale?: string): string {
    const moment = versionMoment(version, locale);
    if (!moment) { return `undated (${shortVersionId(version.versionId)})`; }
    const tied = among.some(other => other.versionId !== version.versionId && !other.deleteMarker
        && versionMoment(other, locale) === moment);
    return tied ? `${moment} (${shortVersionId(version.versionId)})` : moment;
}

/**
 * `versionName` for every version of a list at once, in its order: one formatter and one count of
 * each moment, rather than a scan of the list per version.
 */
export function versionNames(versions: readonly ObjectVersion[], locale?: string): string[] {
    const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' });
    const moments = versions.map(version => {
        const when = toDate(version.lastModified);
        return when ? format.format(when) : '';
    });
    const counts = new Map<string, number>();
    versions.forEach((version, index) => {
        if (!version.deleteMarker && moments[index]) { counts.set(moments[index], (counts.get(moments[index]) ?? 0) + 1); }
    });
    return versions.map((version, index) => {
        const moment = moments[index];
        if (!moment) { return `undated (${shortVersionId(version.versionId)})`; }
        // Another version of the same second: every one counted but this one, which a deletion is not.
        const others = (counts.get(moment) ?? 0) - (version.deleteMarker ? 0 : 1);
        return others > 0 ? `${moment} (${shortVersionId(version.versionId)})` : moment;
    });
}

/** The heading for a day: Today and Yesterday by the reader's calendar, else the date. */
export function dayLabel(when: Date, now: Date, locale?: string): string {
    const midnight = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const days = Math.round((midnight(now) - midnight(when)) / DAY);
    if (days === 0) { return 'Today'; }
    if (days === 1) { return 'Yesterday'; }
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(when);
}

/** "just now", "5 minutes ago", "3 days ago". */
export function ageOf(when: Date | null, now: Date): string {
    if (!when) { return ''; }
    const seconds = Math.max(0, Math.round((now.getTime() - when.getTime()) / 1000));
    const steps: [number, string][] = [[60, 'second'], [60, 'minute'], [24, 'hour'], [30, 'day'], [12, 'month']];
    let value = seconds;
    for (const [size, unit] of steps) {
        if (value < size) { return unit === 'second' ? 'just now' : `${value} ${unit}${value === 1 ? '' : 's'} ago`; }
        value = Math.floor(value / size);
    }
    return `${value} year${value === 1 ? '' : 's'} ago`;
}

function signedBytes(change: number): string {
    if (change === 0) { return 'same size'; }
    return `${change > 0 ? '+' : '−'}${formatBytes(Math.abs(change))}`;
}

/**
 * What a `null` version is called. S3 gives that id to a file written while the bucket was not
 * versioning, before it was ever turned on or while it was suspended. A versioned save older than
 * it means suspended; otherwise either may be true, and the words cover both.
 * Azure is not suspended, only off.
 */
function nullVersionNote(olderVersioned: boolean, status: BucketVersioningStatus | undefined): string {
    return olderVersioned && status !== 'NOT_REPORTED' ? 'Saved while versioning was suspended' : 'Saved while versioning was off';
}

/** S3's everyday class and Azure's everyday tier, which are not worth a note. */
const ORDINARY_CLASSES = new Set(['STANDARD', 'Hot']);

/** Why the row is unusual, then its storage class where that is not Standard: both can be true. */
function noteFor(version: ObjectVersion, below: ObjectVersion | undefined, olderVersioned: boolean,
                 restoredFrom: ReadonlyMap<string, string>, status: BucketVersioningStatus | undefined): string | undefined {
    if (version.deleteMarker) { return version.latest ? 'Deleted' : 'Deleted, then put back'; }
    if (isArchivedClass(version.storageClass)) { return `${version.storageClass}: restore it from the archive first`; }
    const restored = restoredFrom.get(version.versionId);
    // The same bytes saved again, or only the metadata changed.
    const reason = restored ? `Restored from ${restored}`
        : below && sameEtag(version.etag, below.etag) ? 'Same content'
        : version.versionId === NULL_VERSION_ID ? nullVersionNote(olderVersioned, status)
        : undefined;
    const storageClass = version.storageClass && !ORDINARY_CLASSES.has(version.storageClass) ? version.storageClass : undefined;
    return [reason, storageClass].filter(Boolean).join(' · ') || undefined;
}

/**
 * The loaded versions as timeline rows, newest first as listed, each day's first row headed by
 * its day. `restoredFrom` names, by the version a restore made, the version it copied, for the
 * restores this dialog has made.
 */
export function historyRows(versions: readonly ObjectVersion[], now: Date,
                            restoredFrom: ReadonlyMap<string, string> = new Map(), locale?: string,
                            status?: BucketVersioningStatus): HistoryRow[] {
    let lastDay: string | undefined;
    const minute = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' });
    const second = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
    // A save in the same minute as another shows its seconds, so the two rows can be told apart.
    const minutes = new Map<string, number>();
    for (const version of versions) {
        const when = toDate(version.lastModified);
        if (when) { const key = minuteKey(when); minutes.set(key, (minutes.get(key) ?? 0) + 1); }
    }
    return versions.map((version, index) => {
        const when = toDate(version.lastModified);
        const day = when ? dayLabel(when, now, locale) : 'Undated';
        const older = versions.slice(index + 1);
        const below = older.find(entry => !entry.deleteMarker);
        const olderVersioned = older.some(entry => !entry.deleteMarker && entry.versionId !== NULL_VERSION_ID);
        const row: HistoryRow = {
            version,
            time: !when ? '' : (minutes.get(minuteKey(when)) ?? 0) > 1 ? second.format(when) : minute.format(when),
            age: ageOf(when, now),
            current: isCurrent(version),
            ...(day !== lastDay ? { day } : {}),
        };
        const note = noteFor(version, below, olderVersioned, restoredFrom, status);
        if (note) { row.note = note; }
        if (!version.deleteMarker && version.size !== undefined && below?.size !== undefined) {
            row.sizeChange = signedBytes(version.size - below.size);
        }
        lastDay = day;
        return row;
    });
}

function minuteKey(when: Date): string {
    return String(Math.floor(when.getTime() / 60_000));
}

/** The bytes the loaded old versions take up: every version but the current one, deletions excluded. */
export function historySize(versions: readonly ObjectVersion[]): number {
    return versions
        .filter(version => !version.deleteMarker && !isCurrent(version))
        .reduce((total, version) => total + (version.size ?? 0), 0);
}

/** The row the dialog opens on: the newest one below the current file, which is what people look for. */
export function openingRow(rows: readonly HistoryRow[]): HistoryRow | undefined {
    const current = rows.findIndex(row => row.current);
    const below = rows.slice(current + 1).find(row => !row.version.deleteMarker);
    return below ?? rows[0];
}

/** What the selected row lets the owner do, and why not where it cannot. */
export interface RowActions {
    restore: boolean;
    read: boolean;
    /** Delete version: an older version, never the current file or a deletion. */
    purge?: boolean;
    /** Undo deletion: the deletion on top of a deleted file, which removing brings the file back. */
    undelete?: boolean;
    /** Said in the action bar instead of a primary action. */
    explanation?: string;
    /** Why the shown Restore this version or Undo deletion is greyed: the share's level or history refuses it. */
    restoreRefused?: string;
    /** Why the shown Delete version is greyed: the share does not allow deleting versions forever. */
    purgeRefused?: string;
}

export function actionsFor(row: HistoryRow): RowActions {
    const version = row.version;
    if (version.deleteMarker) {
        return version.latest
            ? { restore: false, read: false, undelete: true,
                explanation: 'The file is deleted. Undo the deletion, or restore an older version from the list.' }
            : { restore: false, read: false, explanation: 'The file was deleted here and put back later.' };
    }
    if (isArchivedClass(version.storageClass)) {
        return { restore: false, read: false, purge: !row.current, explanation: `This version is in ${version.storageClass}. `
            + 'Restore it from the archive in your provider\'s console before it can be opened or restored here.' };
    }
    if (row.current) {
        return { restore: false, read: true, explanation: 'This is the file as it is now.' };
    }
    return { restore: true, read: true, purge: true };
}

/** The inline confirmation of Delete version, in red: what goes, the space it frees, and that it cannot be undone. */
export function purgeConfirmation(version: ObjectVersion, fileName: string, among: readonly ObjectVersion[] = [],
                                  locale?: string, status?: BucketVersioningStatus): string {
    const question = `Delete the ${versionName(version, among, locale)} version of ${fileName} forever?`;
    // Azure does not say whether soft delete is on, which keeps the version, and its space, for a while.
    if (status === 'NOT_REPORTED') {
        return `${question} It cannot be restored here afterwards. If blob soft delete is on, Azure keeps it for the days set there.`;
    }
    const frees = version.size ? ` It frees ${formatBytes(version.size)}.` : '';
    return `${question}${frees} It cannot be restored afterwards.`;
}

/**
 * The confirmation a restore asks in the action bar, naming the version and what happens. On a
 * suspended bucket the copy writes the `null` version, which replaces a current `null` version for
 * good: that is said, and no Undo is offered afterwards.
 * Azure tells only that the current file has no version id.
 */
export function restoreConfirmation(version: ObjectVersion, current: ObjectVersion | undefined,
                                    status: BucketVersioningStatus | undefined, fileName: string,
                                    among: readonly ObjectVersion[] = [], locale?: string): string {
    const name = `the ${versionName(version, among, locale)} version of ${fileName}`;
    const question = status === 'SUSPENDED' && current?.versionId === NULL_VERSION_ID
        ? `Restore ${name}? Versioning is suspended, so the current file will be replaced and not kept.`
        : status === 'NOT_REPORTED' && current?.versionId === NULL_VERSION_ID
        ? `Restore ${name}? The current file was saved while versioning was off, so it may be replaced and not kept.`
        : `Restore ${name}? It becomes the current file, and the current one stays in the history.`;
    const size = version.size ?? 0;
    return size >= LARGE_RESTORE_BYTES
        ? `${question} It is ${formatBytes(size)}, so the copy can take several minutes.`
        : question;
}

/** From this size a restore says how big the version is: the copy inside the bucket takes a while. */
export const LARGE_RESTORE_BYTES = 1024 ** 3;

/** Said ahead of a confirmation asked again because the bucket's versioning changed under it. */
export const VERSIONING_CHANGED = 'This bucket\'s versioning has just changed.';

/** Whether the version a restore replaced can be put back: not the `null` version, which it overwrote. */
export function undoable(replacedVersionId: string | undefined): boolean {
    return !!replacedVersionId && replacedVersionId !== NULL_VERSION_ID;
}

/** "VERSIONING ON" and the like, for the dialog's header tag. */
export function statusTag(status: BucketVersioningStatus | undefined): { label: string; tone: 'on' | 'warn' | 'off' } | null {
    switch (status) {
        case 'ON': return { label: 'VERSIONING ON', tone: 'on' };
        case 'SUSPENDED': return { label: 'SUSPENDED', tone: 'warn' };
        case 'NEVER_ON': return { label: 'VERSIONING OFF', tone: 'off' };
        default: return null;
    }
}

/**
 * What an Azure file's history says about the account, which Azure itself does not tell: a current file with no
 * version id was saved while versioning was off. Null where nothing needs saying, or older entries are not loaded.
 */
export function unversionedNotice(versions: readonly ObjectVersion[], complete: boolean, owner: boolean): string | null {
    if (!versions.some(version => version.latest && version.versionId === NULL_VERSION_ID)) { return null; }
    if (versions.length > 1) {
        return 'Versioning was off when this file was last saved. While it is off, a save or a delete keeps no copy of the old file. '
            + 'Versions kept before are still here.';
    }
    if (!complete) { return null; }
    return 'This file has no old versions: the storage account was not keeping them when it was last saved. '
        + (owner ? 'Versioning is turned on for the whole account in the Azure portal, under Data protection.'
            : 'The owner can turn versioning on in the Azure portal.');
}
