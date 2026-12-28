import { ExplorerItem } from '../../common/explorer-item';
import { DAY, HOUR, MINUTE, SECOND } from './log-sql';

/**
 * Names that read as a log. Matched on the whole name so `access.log.1`, `app.log.gz` and
 * `events.ndjson.gz` count, and so the archive formats a log is never stored in (`.tar.gz`,
 * `.zip`) do not.
 */
const LOG_NAME = /\.(log|jsonl|ndjson)(?:\.(\d+))?(\.(?:gz|zst))?$/i;

/** Cloudflare Logpush names each batch `<start>_<end>_<hash>.log.gz`, both times in UTC. */
const LOGPUSH_NAME = /^(\d{8}T\d{6})Z_(\d{8}T\d{6})Z_[0-9a-f]+\.log(\.gz)?$/i;

/**
 * Datadog's log archives: `dt=20261210/hour=14/archive_143201.1234.<id>.json.zst`, JSON lines
 * compressed with zstd (Datadog's default) or gzip (`.json.gz`).
 * Only this name, never any other `.json.gz` or `.json.zst`, which is as often one document (an export, a dump) as lines.
 * The time in it is when Datadog wrote the file, not a stretch its events cover, and its id is
 * random, so the name says nothing of time: the `dt=`/`hour=` folders above it place it.
 */
const DATADOG_ARCHIVE_NAME = /^archive_\d{6}(?:\.\d+)?\.[\w-]+\.json\.(?:gz|zst)$/i;

/**
 * Azure Monitor's archives in Blob Storage: `PT1H.json`, an hour of a resource's logs, and `PT05M.json`,
 * five minutes of a Log Analytics or Sentinel table, `PT05M_1.json` once one is full. The name is a
 * length of time and no more: the `y=/m=/d=/h=/m=` folders above it place it.
 */
const AZURE_ARCHIVE_NAME = /^PT\d+[HM](?:_\d+)?\.json$/;

/** The folder an Azure Monitor archive starts at, above the resource's own path. */
const AZURE_ARCHIVE_ROOT = /(?:^|\/)(?:workspace)?resourceId=(?:\/|$)/i;

/** The dated end of an Azure Monitor path: `y=2026/m=12/d=24/h=08/m=00/`, or as far as it goes. */
const AZURE_DATED = /(?:^|\/)(y=\d{4}(?:\/.*)?)$/;

/**
 * A date in a name or a folder, read as UTC: `2026-10-20`, `2026_10_20`, `20261020`, and any of
 * them followed by an hour, minutes and seconds (`2026-10-20T14`, `2026-10-20_14-30-00`,
 * `20261020T1430Z`). The year must start `20` and the digits stand alone, so a hash or an account
 * id rarely reads as one. A lone `-12` after a day is logback's index (`%d-%i`), not an hour.
 */
const DATE_STAMP = /(?<!\d)(20\d{2})([-_]?)(\d{2})\2(\d{2})(?:([T _-]?)(\d{2})(?:[:._-]?(\d{2})(?:[:._-]?(\d{2}))?)?)?(?!\d)/g;

/**
 * Folders by date: `2026/10/20/`, `2026/10/20/14/`, Hive's `year=2026/month=10/day=20/hour=14/`, and
 * Azure Monitor's `y=2026/m=10/d=20/h=14/`.
 */
const DATE_FOLDERS = /(?:^|\/)(?:y(?:ear)?=)?(20\d{2})\/(?:m(?:onth)?=)?(\d{1,2})\/(?:d(?:ay)?=)?(\d{1,2})(?:\/(?:h(?:our)?=)?(\d{1,2}))?(?=\/|$)/g;

/** A Hive partition by date, `dt=2026-10-20/`, with an optional `hour=14/` below it. */
const DATE_PARTITION = /(?:^|\/)(?:dt|date|ds|day)=([^/]+)(?:\/(?:hour|hr|h)=(\d{1,2}))?(?=\/|$)/g;

/**
 * Above this share of a folder's files within `CLUSTER_WINDOW` of its newest upload, the files were
 * uploaded together and their upload times say nothing of their events. A log shipper writing a
 * file a minute puts ten in any such window, a small share of a folder worth opening.
 */
const CLUSTERED_SHARE = 0.25;
const CLUSTER_WINDOW = 10 * MINUTE;

/** Fewer files placed by upload time than this say nothing either way: the newest is always near itself. */
const CLUSTER_SAMPLE = 10;

/** Where a file's span of time came from. Without one, its upload time stands in for it. */
export type Placement = 'name' | 'path' | 'contents';

/** A stretch of time in epoch ms, both ends in it. */
export type Span = { start: number; end: number };

/** A file the viewer can open, with the span of time it covers when anything says so. */
export interface LogFile {
    item: ExplorerItem;
    /** Epoch ms, from where `placedBy` says. */
    start?: number;
    end?: number;
    placedBy?: Placement;
    /** `n` of a rotated `app.log.n`; the current file is 0. Orders files that nothing else places. */
    rotation?: number;
    /** The folder's files were uploaded together, so this one's upload time is no clue to its events. */
    uploadUntrusted?: boolean;
}

export function looksLikeLog(name: string): boolean {
    return LOG_NAME.test(name) || LOGPUSH_NAME.test(name) || DATADOG_ARCHIVE_NAME.test(name) || AZURE_ARCHIVE_NAME.test(name);
}

/** Whether a folder is in an Azure Monitor archive, whose files sit a dozen folders down and more. */
export function inAzureArchive(path: string): boolean {
    return AZURE_ARCHIVE_ROOT.test(path);
}

/**
 * Where a folder comes in a walk that takes the highest first. In an Azure Monitor archive that is the
 * newest folder of any resource: a date cut short counts as its latest hour, so `y=2026/` is opened
 * before `y=2026/m=11/`. Every other folder ties above them all.
 */
export function walkRank(path: string): string {
    const dated = inAzureArchive(path) ? AZURE_DATED.exec(path.replace(/\/$/, ''))?.[1] : undefined;
    return dated ? `${dated}/~` : '~';
}

/**
 * An Azure Monitor file as JSON lines. Most are already; a flow log's is one document,
 * `{"records": [...]}`, whose records are the rows.
 */
export function azureRecordLines(name: string, bytes: Uint8Array): Uint8Array {
    if (!AZURE_ARCHIVE_NAME.test(name) || !/^\s*\{\s*"records"\s*:\s*\[/.test(new TextDecoder().decode(bytes.subarray(0, 200)))) {
        return bytes;
    }
    try {
        const { records } = JSON.parse(new TextDecoder().decode(bytes)) as { records: unknown[] };
        return new TextEncoder().encode(records.map(record => JSON.stringify(record)).join('\n'));
    } catch {
        // A document a line is JSON lines after all.
        return bytes;
    }
}

function parseCompactUtc(stamp: string): number {
    return Date.UTC(+stamp.slice(0, 4), +stamp.slice(4, 6) - 1, +stamp.slice(6, 8),
        +stamp.slice(9, 11), +stamp.slice(11, 13), +stamp.slice(13, 15));
}

/**
 * A stretch from `start`, its end the stretch's last millisecond: `overlaps` takes an end as
 * reached, so 13:00 to 14:00 would also count for a range that starts at 14:00.
 */
function bucket(start: number, length: number): Span {
    return { start, end: start + length - 1 };
}

function optionalNumber(part: string | undefined): number | undefined {
    return part === undefined ? undefined : +part;
}

/** A UTC instant from its parts, or undefined unless each is in range and the day exists. */
function utcMoment(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number | undefined {
    if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) { return undefined; }
    const at = Date.UTC(year, month - 1, day, hour, minute, second);
    return new Date(at).getUTCDate() === day ? at : undefined;
}

/**
 * The moment a date in `text` names and how long a stretch it names: a day, hour, minute or second.
 * Of several, the most precise wins and then the last, so an account id ahead of an ALB log's
 * stamp does not.
 */
function dateStamp(text: string): { start: number; length: number } | undefined {
    let best: { start: number; length: number } | undefined;
    for (const m of text.matchAll(DATE_STAMP)) {
        const [minute, second] = [m[7], m[8]].map(optionalNumber);
        const hour = m[5] === '-' && minute === undefined ? undefined : optionalNumber(m[6]);
        const start = utcMoment(+m[1], +m[3], +m[4], hour, minute, second);
        if (start === undefined) { continue; }
        const length = second !== undefined ? SECOND : minute !== undefined ? MINUTE : hour !== undefined ? HOUR : DAY;
        if (!best || length <= best.length) { best = { start, length }; }
    }
    return best;
}

/**
 * The span a date in `text` stands for. A day or an hour is a stretch of its own; a minute or a
 * second marks where a file's stretch begins or ends (logback names a file by its start, ALB by
 * its end), so the file counts as the hour on either side of it.
 */
export function dateWindow(text: string): Span | undefined {
    const stamp = dateStamp(text);
    if (!stamp) { return undefined; }
    return stamp.length < HOUR ? bucket(stamp.start - HOUR, 2 * HOUR) : bucket(stamp.start, stamp.length);
}

/**
 * The span the folders above a file stand for, when they are laid out by date. Of every layout's
 * dates the deepest wins, ties going to the plainer layout: `archive/2026/10/01/logs/2026/10/20/`
 * and `dt=2026-10-01/20261020/` are both the 20th. A date that ends before `from` is not counted.
 */
export function folderWindow(folders: string, from = 0): Span | undefined {
    let best: { at: number; span: Span } | undefined;
    const offer = (at: number, span: Span | undefined) => {
        if (span && at >= from && (!best || at > best.at)) { best = { at, span }; }
    };
    for (const m of folders.matchAll(DATE_FOLDERS)) {
        const hour = optionalNumber(m[4]);
        const start = utcMoment(+m[1], +m[2], +m[3], hour);
        offer(m.index + m[0].length, start === undefined ? undefined : bucket(start, hour === undefined ? DAY : HOUR));
    }
    for (const m of folders.matchAll(DATE_PARTITION)) {
        const day = dateStamp(m[1]);
        const hour = optionalNumber(m[2]);
        offer(m.index + m[0].length, day && hour !== undefined && hour <= 23 && day.length === DAY
            ? bucket(day.start + hour * HOUR, HOUR) : dateWindow(m[1]));
    }
    // A folder named for its day, as Logpush keeps `20261020/`.
    for (const m of folders.matchAll(/[^/]+/g)) {
        offer(m.index + m[0].length, dateWindow(m[0]));
    }
    return best?.span;
}

/**
 * A listed log file, placed by its name and else by its folders. A date that ends above `viewed`
 * (the folder the viewer opened), as in `backups/2023-05-01/logs/`, is when the folder was put away,
 * not when its files' events happened; one that runs into it, as `2026/` opened over `10/20/`, counts.
 */
export function logFileBelow(viewed: string, item: ExplorerItem): LogFile {
    const rotation = +(LOG_NAME.exec(item.name)?.[2] ?? 0);
    const logpush = LOGPUSH_NAME.exec(item.name);
    if (logpush) {
        const start = parseCompactUtc(logpush[1]);
        return { item, ...bucket(start, Math.max(1, parseCompactUtc(logpush[2]) - start)), placedBy: 'name', rotation };
    }
    const named = DATADOG_ARCHIVE_NAME.test(item.name) ? undefined : dateWindow(item.name);
    if (named) { return { item, ...named, placedBy: 'name', rotation }; }
    const path = item.displayPath || item.id;
    const folders = path.slice(0, path.lastIndexOf('/') + 1);
    const root = viewed.replace(/\/$/, '');
    const filed = folderWindow(folders, root && folders.startsWith(`${root}/`) ? root.length : 0);
    return filed ? { item, ...filed, placedBy: 'path', rotation } : { item, rotation };
}

/** A log file opened on its own, or listed with no folder to leave out. */
export function logFile(item: ExplorerItem): LogFile {
    return logFileBelow('', item);
}

/** When the file was uploaded, which is when its last event happened only for a file written as it goes. */
function uploadTime(file: LogFile): number | undefined {
    const modified = file.item.lastModified ? Date.parse(file.item.lastModified) : NaN;
    return isNaN(modified) ? undefined : modified;
}

/** When a file's contents happened, as far as anything says: its own span, else its upload time when that is a clue. */
export function fileTime(file: LogFile): number | undefined {
    if (file.end !== undefined) { return file.end; }
    return file.uploadUntrusted ? undefined : uploadTime(file);
}

/** When a file's contents began: its own span's start, else the same as `fileTime`. */
function fileStart(file: LogFile): number | undefined {
    return file.start ?? fileTime(file);
}

/** A file nothing places in time until it loads, so every range may hold its events. */
export function isUntimed(file: LogFile): boolean {
    return fileTime(file) === undefined;
}

/** A file whose only time is its upload time, which says nothing once the folder was uploaded in one go. */
export function distrustUpload(file: LogFile): LogFile {
    return file.placedBy ? file : { ...file, uploadUntrusted: true };
}

/** Whether the files were uploaded in one go, so that their upload times say nothing of their events. */
export function uploadsClustered(files: LogFile[]): boolean {
    const times: number[] = [];
    let newest = -Infinity;
    for (const file of files) {
        const time = file.placedBy ? undefined : uploadTime(file);
        if (time === undefined) { continue; }
        times.push(time);
        newest = Math.max(newest, time);
    }
    if (times.length < CLUSTER_SAMPLE) { return false; }
    let recent = 0;
    for (const time of times) {
        if (time >= newest - CLUSTER_WINDOW) { recent++; }
    }
    return recent >= times.length * CLUSTERED_SHARE;
}

/** Whether a file may hold events in a range: a file whose time is unknown may, and an open end is unbounded. */
export function overlaps(file: LogFile, from?: number, to?: number): boolean {
    const start = fileStart(file);
    const end = fileTime(file);
    if (end === undefined) { return true; }
    return (from === undefined || end >= from) && (to === undefined || start <= to);
}

/**
 * Newest first. Files nothing places come last, and among files that tie, the current one of a
 * rotation before `.1` before `.2`, then the latest upload.
 */
function newestFirst(a: LogFile, b: LogFile): number {
    const ta = fileTime(a);
    const tb = fileTime(b);
    if (ta !== tb) {
        if (ta === undefined) { return 1; }
        if (tb === undefined) { return -1; }
        return tb - ta;
    }
    return (a.rotation ?? 0) - (b.rotation ?? 0) || (uploadTime(b) ?? 0) - (uploadTime(a) ?? 0);
}

/**
 * The files to load for a time range, newest first, at most `limit` of them. A file whose time is
 * unknown is kept, since nothing says it is outside the range. A range end left open is unbounded.
 */
export function selectLogFiles(files: LogFile[], limit: number, from?: number, to?: number): LogFile[] {
    return files.filter(file => overlaps(file, from, to)).sort(newestFirst).slice(0, limit);
}

/** The earliest and latest moments the files cover, or undefined when no file says. */
export function filesSpan(files: LogFile[]): { from: number; to: number } | undefined {
    // A loop, not Math.min(...times): a month of 30-second batches is more arguments than the stack holds.
    let from = Infinity;
    let to = -Infinity;
    for (const file of files) {
        const start = fileStart(file);
        const end = fileTime(file);
        if (start !== undefined) { from = Math.min(from, start); }
        if (end !== undefined) { to = Math.max(to, end); }
    }
    return from <= to ? { from, to } : undefined;
}

/**
 * What a file holds, read from its first bytes: JSON lines when the first thing in it is an
 * object, plain text otherwise, and undefined when it holds nothing but whitespace. A byte-order
 * mark is skipped.
 */
export function sniffFormat(bytes: Uint8Array): 'json' | 'text' | undefined {
    let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) {
        i++;
    }
    if (i >= bytes.length) { return undefined; }
    return bytes[i] === 0x7b ? 'json' : 'text';
}
