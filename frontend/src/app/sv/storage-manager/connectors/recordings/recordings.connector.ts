import { catchError, EMPTY, expand, from, map, Observable, of, reduce, switchMap, tap, throwError } from 'rxjs';
import { Connector, FolderListing, FolderPage, ListOptions, PageOptions } from '../connector';
import { ConnectorCapabilities, ItemCapabilities, NO_CAPABILITIES } from '../capabilities';
import { ConnectorId } from '../connector-id';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { PlacePermission } from '../../common/access-level';
import { getFileExtension } from '../../common/key-path';
import { S3Object } from '../../service/dto/s3-object';
import { StoredFile, WrittenFile } from '../../service/dto/stored-file';
import { ListPage } from '../../service/dto/list-page';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { BatchPresignResult } from '../../service/dto/BatchPresignResult';
import { FileCopiedMoved } from '../../file-actions/file-copy-move/FileCopiedMoved';
import { UploadingFile } from '../../service/dto/uploading-file';
import { UploadOutcome } from '../upload-progress';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { UnfinishedUpload, UnfinishedUploadParts } from '../../service/dto/unfinished-upload';
import { BucketExposure } from '../../service/dto/bucket-exposure';
import { BucketSizeChunk, BucketMetrics } from '../../service/dto/bucket-size';
import { RecordingFile, RecordingMeeting, RecordingPlace, RecordingsApiService, RecordingUser } from './recordings-api';
import { readOnlyProperties } from '../properties-pairs';
import { userFacing } from '../../../../service/user-facing-error';
import {
    areaFolderId, fileSegment, meetingFolderId, meetingIdOf, monthFolderId, parseRecordingId, recordingFileId,
    twoDigits, yearFolderId, RECORDING_AREAS, RecordingArea, RecordingId,
} from './recording-id';

/**
 * Recordings are FULL because Move to trash (`canDelete`) needs FULL; `write: false` still keeps
 * Upload, New folder and Paste away. Elsewhere, the trash included, rows are READ: no Delete, but
 * Restore stays.
 */
const UNDER_RECORDINGS: PlacePermission = 'FULL';
const ELSEWHERE: PlacePermission = 'READ';

const AREA_LABEL: Record<RecordingArea, string> = { recordings: 'Recordings', trash: 'Trash' };

/** Only a file the provider has finished processing can be read. */
const COMPLETED = 'completed';
/** A file in the recycle bin (Webex says so of every file of a recording there): finished, not processing. */
const DELETED = 'deleted';

export const RECORDINGS_CAPABILITIES: ConnectorCapabilities = Object.freeze({
    ...NO_CAPABILITIES,
    view: true,
    download: true,
    copy: true,
    properties: true,
    // Delete moves to the provider's trash; `trash` says so in the menus and dialogs.
    delete: true,
    trash: true,
    restore: true,
    history: false,
    addRoot: false,
    write: false,
    editProperties: false,
    emptyFoldersVanish: false,
    stopFolderDelete: false,
});

/**
 * A provider's cloud recordings (Zoom, Webex), browsed as Recordings › year › month › meeting ›
 * files through the backend. A user is a root: `me` on a personal connection, the user's email on a
 * company one. Each provider names its connector and the few places it differs.
 */
export abstract class RecordingsConnector implements Connector {

    protected abstract readonly connectorId: ConnectorId;
    /** 'Zoom', in messages and properties. */
    protected abstract readonly provider: string;
    /** Whether one file of a meeting can be moved to the trash and back; Webex moves whole recordings. */
    protected abstract readonly perFileTrash: boolean;
    /** Whether a month's listing carries every file of a meeting; Webex's lists the video alone. */
    protected abstract readonly listingHasAllFiles: boolean;

    /** Meetings as the last listing or read gave them, by connection, user, area and uuid. */
    private readonly meetings = new Map<string, RecordingMeeting>();
    /** File ids whose file the provider has not finished, which `itemCapabilities` cannot ask about. */
    private readonly unfinished = new Set<string>();

    protected constructor(private api: RecordingsApiService) {
    }

    capabilities(): ConnectorCapabilities {
        return RECORDINGS_CAPABILITIES;
    }

    itemCapabilities(item: ExplorerItem): ItemCapabilities {
        const id = parseRecordingId(item.id);
        const inMeeting = !!id?.meeting;
        const inRecordings = id?.area === 'recordings';
        const movable = inMeeting && (this.perFileTrash || id.file === undefined);
        const own: ItemCapabilities = {
            delete: movable && inRecordings,
            restore: movable && !inRecordings,
        };
        // The provider serves a recording's bytes only from Recordings; in the trash, Restore is what is left.
        const unreadable = { view: false, download: false, copy: false };
        if (item.isFolder) {
            // A meeting under Recordings can be copied or downloaded whole; nothing else can.
            return { ...own, ...(inMeeting && inRecordings ? { view: false } : unreadable) };
        }
        return !inRecordings || this.unfinished.has(item.id) ? { ...own, ...unreadable } : own;
    }

    /**
     * A company connection's roots are its users' emails, which the backend accepts as user ids and which,
     * unlike an id, name someone in the picker and breadcrumb. A personal connection's one root is `me`.
     */
    listRoots(connectionId: string): Observable<string[]> {
        return this.api.allUsers(connectionId).pipe(map(users => users.map(rootOf)));
    }

    // The tree-table would name a meeting by its encoded uuid from the key; listItems names rows.
    list(_scope: ConnectionScope, _parentId: string, _opts?: ListOptions): Observable<S3Object[]> {
        return this.refuse(`show ${this.provider} recordings in this view`);
    }

    /**
     * The whole folder, for downloads and other bulk readers: a meeting's unfinished files are left
     * out, as `listPaged` leaves them out of a copy. Browsing pages through `listItemsPage`, which
     * still shows them.
     */
    listItems(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<FolderListing> {
        return this.listItemsPage(scope, parentId, opts).pipe(
            expand(page => page.nextToken
                ? this.listItemsPage(scope, parentId, { ...opts, token: page.nextToken })
                : EMPTY),
            reduce((listing, page) => ({
                rows: listing.rows.concat(page.rows.filter(r => r.isFolder || !this.unfinished.has(r.id))),
                folderPermission: listing.folderPermission ?? page.folderPermission,
            }), { rows: [] as ExplorerItem[], folderPermission: undefined as PlacePermission | undefined }),
        );
    }

    listItemsPage(scope: ConnectionScope, parentId: string, opts?: PageOptions): Observable<FolderPage> {
        const folderPermission = permissionOf(parentId);
        if (opts?.foldersOnly && parseRecordingId(parentId)?.meeting !== undefined) {
            // A meeting holds no folders.
            return of({ rows: [], ...(opts.token ? {} : { folderPermission }) });
        }
        return this.page(scope, parentId, opts?.token).pipe(map(({ rows, nextToken }) => ({
            rows: opts?.foldersOnly ? rows.filter(r => r.isFolder) : rows,
            // Only the first page answers for the folder.
            ...(opts?.token ? {} : { folderPermission }),
            ...(nextToken ? { nextToken } : {}),
        })));
    }

    private page(scope: ConnectionScope, parentId: string,
                 token?: string): Observable<{ rows: ExplorerItem[]; nextToken?: string }> {
        if (!parentId) {
            return of({ rows: RECORDING_AREAS.map((area, i) =>
                folderRow('', '', areaFolderId(area), AREA_LABEL[area], { rank: i })) });
        }
        const id = parseRecordingId(parentId);
        if (!id || id.file !== undefined) {
            return this.refuse(`list '${parentId}'`);
        }
        const user = scope.rootId;
        const trash = id.area === 'trash';
        const at = AREA_LABEL[id.area];
        if (id.year === undefined) {
            return this.api.years(scope.connectionId, user).pipe(map(years => ({
                rows: years.map((year, i) => folderRow(parentId, at, yearFolderId(id.area, year), String(year), { rank: i })),
            })));
        }
        const yearAt = `${at}/${id.year}`;
        if (id.month === undefined) {
            return this.api.months(scope.connectionId, user, id.year, trash).pipe(map(months => ({
                rows: months.map((m, i) => folderRow(parentId, yearAt, monthFolderId(id.area, id.year, m.month),
                    twoDigits(m.month), { rank: i })),
            })));
        }
        const monthAt = `${yearAt}/${twoDigits(id.month)}`;
        if (id.meeting === undefined) {
            return this.api.meetings(scope.connectionId, user, id.year, id.month, trash, token).pipe(
                map(page => ({
                    // No rank: a page cannot know its offset. A folder name starts with its date.
                    rows: (page.meetings ?? []).map(meeting => {
                        if (this.listingHasAllFiles) {
                            this.remember(scope, id.area, meeting);
                        }
                        return folderRow(parentId, monthAt,
                            meetingFolderId(id.area, id.year, id.month, meeting.uuid), meeting.folderName,
                            { lastModified: meeting.startTime });
                    }),
                    nextToken: page.nextPageToken || undefined,
                })));
        }
        return this.meetingOf(scope, id, true).pipe(map(meeting => ({
            rows: meeting.files.map(file => this.fileRow(parentId, `${monthAt}/${meeting.folderName}`, file, trash)),
        })));
    }

    private fileRow(meetingId: string, at: string, file: RecordingFile, trash: boolean): ExplorerItem {
        const id = recordingFileId(meetingId, file.name);
        // A provider's trash may send its files with no status (Zoom does).
        const processing = !trash && file.status !== COMPLETED && file.status !== DELETED;
        if (processing) {
            this.unfinished.add(id);
        } else {
            this.unfinished.delete(id);
        }
        const label = processing ? `${file.name} (processing)` : file.name;
        return {
            id, parentId: meetingId, name: label, displayPath: `${at}/${file.name}`, isFolder: false,
            // 0 is a size the provider does not know before the download (Webex's audio).
            extension: getFileExtension(file.name), size: file.size || undefined,
            lastModified: file.recordingStart, permission: permissionOf(id),
        };
    }

    ancestors(scope: ConnectionScope, folderId: string): Observable<ExplorerItem[]> {
        const id = parseRecordingId(folderId);
        const meetingName$ = id?.meeting !== undefined
            ? this.meetingOf(scope, id).pipe(
                map(meeting => meeting.folderName),
                // A breadcrumb is not worth losing the folder over.
                catchError(() => of(id.meeting)))
            : of('');
        return meetingName$.pipe(map(meetingName => {
            const chain: ExplorerItem[] = [{
                id: '', parentId: '', name: scope.rootId, displayPath: '', isFolder: true, extension: '',
                permission: ELSEWHERE,
            }];
            const descend = (into: string, label: string) => {
                const parent = chain[chain.length - 1];
                chain.push(folderRow(parent.id, parent.displayPath, into, label));
            };
            if (!id) {
                return chain;
            }
            descend(areaFolderId(id.area), AREA_LABEL[id.area]);
            if (id.year !== undefined) {
                descend(yearFolderId(id.area, id.year), String(id.year));
            }
            if (id.month !== undefined) {
                descend(monthFolderId(id.area, id.year, id.month), twoDigits(id.month));
            }
            if (id.meeting !== undefined) {
                descend(meetingIdOf(id), meetingName);
            }
            return chain;
        }));
    }

    /** What a meeting copy walks: its finished files, keyed by the ids `downloadStream` reads. */
    listPaged(scope: ConnectionScope, parentId: string, _startToken?: string): Observable<ListPage> {
        const id = parseRecordingId(parentId);
        const meetingId = id && meetingIdOf(id);
        if (!meetingId || id.file !== undefined) {
            return this.refuse('copy a whole month or year at once — open a meeting first');
        }
        return this.meetingOf(scope, id, true).pipe(map(meeting => ({
            files: meeting.files.filter(f => f.status === COMPLETED).map(file => ({
                bucket: scope.rootId, key: recordingFileId(meetingId, file.name), size: file.size || undefined,
                lastModified: file.recordingStart, permission: permissionOf(meetingId),
            })),
        })));
    }

    createFolder(_scope: ConnectionScope, _parentId: string, _name: string): Observable<S3Object> {
        return this.refuse('createFolder');
    }

    /** To the provider's trash: a whole meeting, or one file where `perFileTrash`. Only under Recordings. */
    delete(scope: ConnectionScope, id: string): Observable<unknown> {
        return this.moveOut(scope, id, 'recordings', `move '${id}' to the trash`, (place, file) => file
            ? this.api.trashFile(scope.connectionId, place, file)
            : this.api.trashMeeting(scope.connectionId, place));
    }

    /** A meeting folder, moved to the trash in one request. Emits once, with what it held where known. */
    deletePrefix(scope: ConnectionScope, id: string): Observable<unknown> {
        const parsed = parseRecordingId(id);
        if (parsed?.file !== undefined) {
            return this.refuse(`move '${id}' to the trash`);
        }
        const held = parsed ? this.meetings.get(this.meetingKey(scope, parsed))?.files.length : undefined;
        return this.delete(scope, id).pipe(map(() => (held === undefined ? null : { deleted: held })));
    }

    restore(scope: ConnectionScope, id: string): Observable<unknown> {
        return this.moveOut(scope, id, 'trash', `restore '${id}'`,
            (place, file) => this.api.restore(scope.connectionId, place, file));
    }

    /** Moves a meeting or one of its files out of `area`, by the file's provider id where it is a file. */
    private moveOut(scope: ConnectionScope, id: string, area: RecordingArea, refusal: string,
                    send: (place: RecordingPlace, file?: string) => Observable<void>): Observable<void> {
        const parsed = parseRecordingId(id);
        if (parsed?.area !== area || parsed.meeting === undefined
            || (parsed.file !== undefined && !this.perFileTrash)) {
            return this.refuse(refusal);
        }
        const place = this.place(scope, parsed);
        const sent$ = parsed.file === undefined
            ? send(place)
            : this.fileOf(scope, parsed).pipe(switchMap(file => send(place, file.id)));
        return sent$.pipe(tap(() => this.forget(scope, parsed)));
    }

    copy(_scope: ConnectionScope, _sourceObject: S3Object, _destinationRootId: string,
         _destinationId: string, _deleteAfterCopy: boolean,
         _destinationScope?: ConnectionScope): Observable<FileCopiedMoved> {
        return this.refuse(`copy within ${this.provider}`);
    }

    upload(_scope: ConnectionScope, _file: UploadingFile): Observable<UploadOutcome> {
        return this.refuse('upload');
    }

    releaseBatch(_batchId: string): void {
    }

    releaseAll(): void {
    }

    /** Through the backend, which streams from the provider; HttpClient keeps the sign-in interceptors. */
    downloadStream(scope: ConnectionScope, id: string): Observable<ReadableStream> {
        return this.content(scope, id).pipe(map(blob => blob.stream()));
    }

    readHead(scope: ConnectionScope, id: string, maxBytes: number): Observable<Blob> {
        return this.withFile(scope, id, (place, file) =>
            this.api.fileContent(scope.connectionId, place, file.id, maxBytes)).pipe(
            // A server that ignored the Range sent the whole file.
            map(blob => blob.size > maxBytes ? blob.slice(0, maxBytes) : blob));
    }

    readFile(scope: ConnectionScope, id: string): Observable<StoredFile> {
        return this.content(scope, id).pipe(
            switchMap(blob => from(blob.arrayBuffer())),
            map(buffer => ({ bytes: new Uint8Array(buffer) })));
    }

    private content(scope: ConnectionScope, id: string): Observable<Blob> {
        return this.withFile(scope, id, (place, file) => this.api.fileContent(scope.connectionId, place, file.id));
    }

    /** A link the backend resolved, which a `<video>` streams and seeks itself. */
    streamingUrl(scope: ConnectionScope, id: string): Observable<string | undefined> {
        return this.withFile(scope, id, (place, file) => this.api.fileLink(scope.connectionId, place, file.id));
    }

    mediaUrl(scope: ConnectionScope, id: string): Observable<{ presignedLink: string }> {
        return this.streamingUrl(scope, id).pipe(map(presignedLink => ({ presignedLink })));
    }

    writeFile(_scope: ConnectionScope, _id: string, _body: Blob, _ext: string): Observable<WrittenFile> {
        return this.refuse('writeFile');
    }

    getProperties(scope: ConnectionScope, id: string): Observable<ObjectMetadata> {
        const parsed = parseRecordingId(id);
        if (parsed?.file === undefined) {
            return this.refuse('getProperties');
        }
        return this.meetingOf(scope, parsed).pipe(switchMap(meeting => {
            const file = findFile(meeting, parsed.file);
            return file ? of(properties(meeting, file, this.provider)) : this.gone<ObjectMetadata>(parsed.file);
        }));
    }

    setProperties(_scope: ConnectionScope, _id: string, _properties: ObjectMetadata): Observable<ObjectMetadata> {
        return this.refuse('setProperties');
    }

    share(_scope: ConnectionScope, _id: string, _duration: number): Observable<{ presignedLink: string }> {
        return this.refuse('share');
    }

    shareBatch(_scope: ConnectionScope, _ids: string[], _duration: number): Observable<BatchPresignResult> {
        return this.refuse('shareBatch');
    }

    listUnfinishedUploads(_scope: ConnectionScope): Observable<UnfinishedUpload[]> {
        return this.refuse('listUnfinishedUploads');
    }

    measureUnfinishedUpload(_scope: ConnectionScope, _key: string, _uploadId: string): Observable<UnfinishedUploadParts> {
        return this.refuse('measureUnfinishedUpload');
    }

    abortMultipartUpload(_scope: ConnectionScope, _key: string, _uploadId: string): Observable<void> {
        return this.refuse('abortMultipartUpload');
    }

    checkExposure(_scope: ConnectionScope): Observable<BucketExposure> {
        return this.refuse('checkExposure');
    }

    measureBucketChunk(_scope: ConnectionScope, _resumeFrom?: string): Observable<BucketSizeChunk> {
        return this.refuse('measureBucketChunk');
    }

    readBucketMetrics(_scope: ConnectionScope): Observable<BucketMetrics> {
        return this.refuse('readBucketMetrics');
    }

    private withFile<T>(scope: ConnectionScope, id: string,
                        read: (place: RecordingPlace, file: RecordingFile) => Observable<T>): Observable<T> {
        const parsed = parseRecordingId(id);
        if (parsed?.file === undefined) {
            return this.refuse(`read '${id}', which is a folder rather than a file`);
        }
        return this.fileOf(scope, parsed).pipe(switchMap(file => read(this.place(scope, parsed), file)));
    }

    private fileOf(scope: ConnectionScope, id: RecordingId): Observable<RecordingFile> {
        return this.meetingOf(scope, id).pipe(switchMap(meeting => {
            const file = findFile(meeting, id.file);
            return file ? of(file) : this.gone<RecordingFile>(id.file);
        }));
    }

    /**
     * From what the listing remembered, else asked again; `fresh` always asks. A trashed meeting is
     * found in its month's trash listing: GET /meeting reads the active recordings only. So where a
     * listing does not carry every file (`listingHasAllFiles` false, Webex), a recycle-bin folder
     * lists only the files that listing names, the video alone; Restore still acts on the whole.
     */
    private meetingOf(scope: ConnectionScope, id: RecordingId, fresh = false): Observable<RecordingMeeting> {
        const key = this.meetingKey(scope, id);
        const held = this.meetings.get(key);
        if (held && !fresh) {
            return of(held);
        }
        const read$ = id.area === 'trash'
            ? this.inTrash(scope, id)
            : this.api.meeting(scope.connectionId, this.place(scope, id))
                .pipe(catchError(error => this.unreadMeeting(scope, id, error)));
        return read$.pipe(tap(meeting => this.meetings.set(key, meeting)));
    }

    private inTrash(scope: ConnectionScope, id: RecordingId): Observable<RecordingMeeting> {
        return this.inMonth(scope, id, true).pipe(
            switchMap(found => found ? of(found) : this.gone<RecordingMeeting>(id.meeting)));
    }

    private inMonth(scope: ConnectionScope, id: RecordingId, trash: boolean): Observable<RecordingMeeting | undefined> {
        const page = (token?: string) =>
            this.api.meetings(scope.connectionId, scope.rootId, id.year, id.month, trash, token);
        return page().pipe(
            expand(p => !p.meetings?.some(m => m.uuid === id.meeting) && p.nextPageToken
                ? page(p.nextPageToken) : EMPTY),
            reduce((found, p) => found ?? p.meetings?.find(m => m.uuid === id.meeting), undefined as RecordingMeeting | undefined));
    }

    /** The provider lists a meeting it has not finished processing, but will not read it alone until it has. */
    private unreadMeeting(scope: ConnectionScope, id: RecordingId, error: any): Observable<never> {
        if (error?.status !== 404 || id.area !== 'recordings') {
            return throwError(() => error);
        }
        return this.inMonth(scope, id, false).pipe(
            catchError(() => throwError(() => error)),
            switchMap(listed => throwError(() => userFacing(new Error(listed
                ? `${this.provider} is still processing this recording. Try again in a few minutes.`
                : `This recording is no longer in ${this.provider}. It may have been deleted or moved to the trash.`)))));
    }

    private place(scope: ConnectionScope, id: RecordingId): RecordingPlace {
        return { user: scope.rootId, meeting: id.meeting };
    }

    private meetingKey(scope: ConnectionScope, id: { area: RecordingArea; meeting?: string }): string {
        return JSON.stringify([scope.connectionId, scope.rootId, id.area, id.meeting]);
    }

    private remember(scope: ConnectionScope, area: RecordingArea, meeting: RecordingMeeting): void {
        this.meetings.set(this.meetingKey(scope, { area, meeting: meeting.uuid }), meeting);
    }

    /** The meeting moved between Recordings and Trash: neither side's copy is current. */
    private forget(scope: ConnectionScope, id: RecordingId): void {
        for (const area of RECORDING_AREAS) {
            this.meetings.delete(this.meetingKey(scope, { area, meeting: id.meeting }));
        }
    }

    private gone<T>(name: string): Observable<T> {
        return throwError(() => new Error(
            `'${name}' is no longer in this meeting. It may have been moved to the trash since the`
            + ' folder was listed.'));
    }

    private refuse<T>(operation: string): Observable<T> {
        return throwError(() => new UnsupportedByConnector(operation, this.connectorId));
    }
}

function findFile(meeting: RecordingMeeting, name: string): RecordingFile | undefined {
    return meeting.files.find(f => fileSegment(f.name) === name);
}

function permissionOf(id: string): PlacePermission {
    return id.startsWith(areaFolderId('recordings')) ? UNDER_RECORDINGS : ELSEWHERE;
}

function folderRow(parentId: string, at: string, id: string, label: string,
                   extra: { lastModified?: string; rank?: number } = {}): ExplorerItem {
    return {
        id, parentId, name: label, displayPath: at ? `${at}/${label}` : label,
        isFolder: true, extension: '', lastModified: extra.lastModified, rank: extra.rank,
        permission: permissionOf(id),
    };
}

function properties(meeting: RecordingMeeting, file: RecordingFile, provider: string): ObjectMetadata {
    return readOnlyProperties([
        ['Meeting', meeting.topic],
        ['Host', meeting.hostEmail],
        ['Started', meeting.startTime],
        ['Duration (minutes)', meeting.duration],
        ['Kind', file.kind],
        [`${provider} file type`, file.fileType],
        ['Recording type', file.recordingType],
        ['Size', file.size || undefined],
        ['Recording started', file.recordingStart],
        ['Recording ended', file.recordingEnd],
        ['Status', file.status],
    ]);
}

/** The root a user is browsed under: `me`, else the email, else the id when the provider sent no email. */
export function rootOf(user: RecordingUser): string {
    return user.id === 'me' ? 'me' : (user.email || user.id);
}
