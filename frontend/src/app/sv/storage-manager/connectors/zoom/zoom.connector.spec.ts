import { HttpClientTestingModule, HttpTestingController, TestRequest } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, lastValueFrom, toArray } from 'rxjs';
import { ZoomConnector } from './zoom.connector';
import { RecordingMeeting, RecordingsReauthorizeRequired } from '../recordings/recordings-api';
import { meetingFolderId, recordingFileId } from '../recordings/recording-id';
import { ConnectionScope } from '../../common/connection-scope';
import { effectiveCapabilities } from '../capabilities';
import { canDelete } from '../../common/access-level';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { ExplorerItem } from '../../common/explorer-item';

const SCOPE: ConnectionScope = { connectionId: 'c1', rootId: 'me', connector: 'zoom' };
const UUID = 'ab/c+d==';
const MEETING = meetingFolderId('recordings', 2026, 10, UUID);
const TRASHED = meetingFolderId('trash', 2026, 10, UUID);

function meeting(over: Partial<RecordingMeeting> = {}): RecordingMeeting {
    return {
        uuid: UUID, id: 1, topic: 'Weekly sync', startTime: '2026-10-20T12:00:00Z', duration: 30,
        folderName: '2026-10-20 14.00 Weekly sync', totalSize: 30,
        files: [
            { id: 'f-video', name: 'Speaker view.mp4', fileType: 'MP4', kind: 'VIDEO', size: 20, status: 'completed',
                recordingStart: '2026-10-20T12:00:00Z' },
            { id: 'f-vtt', name: 'Transcript.vtt', fileType: 'TRANSCRIPT', kind: 'TRANSCRIPT', size: 10,
                status: 'completed' },
            { id: 'f-wip', name: 'Audio.m4a', fileType: 'M4A', kind: 'AUDIO', size: 0, status: 'processing' },
        ],
        ...over,
    };
}

describe('ZoomConnector', () => {
    let connector: ZoomConnector;
    let http: HttpTestingController;

    beforeEach(() => {
        TestBed.configureTestingModule({ imports: [HttpClientTestingModule] });
        connector = TestBed.inject(ZoomConnector);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    const expectGet = (path: string): TestRequest => http.expectOne(r => r.method === 'GET' && r.url.endsWith(`/api/zoom/c1${path}`));

    /** Pages the meeting folder as a view does, which reads the meeting and stamps its rows. */
    async function openMeeting(id = MEETING): Promise<ExplorerItem[]> {
        const listing = firstValueFrom(connector.listItemsPage(SCOPE, id));
        if (id === TRASHED) {
            // A trashed meeting is read from its month's trash listing, never GET /meeting.
            const request = expectGet('/meetings');
            expect(request.request.params.get('trash')).toBe('true');
            request.flush({ meetings: [meeting()] });
            return (await listing).rows;
        }
        const request = expectGet('/meeting');
        expect(request.request.params.get('meeting')).toBe(UUID);
        expect(request.request.params.get('user')).toBe('me');
        request.flush(meeting());
        return (await listing).rows;
    }

    it('shows Recordings and Trash at the root, without a request', async () => {
        const listing = await firstValueFrom(connector.listItems(SCOPE, ''));

        expect(listing.rows.map(r => [r.id, r.name])).toEqual([['recordings/', 'Recordings'], ['trash/', 'Trash']]);
        expect(listing.rows[0].permission).toBe('FULL');
        expect(listing.rows[1].permission).toBe('READ');
    });

    it('lists years, then the months that have recordings', async () => {
        const years = firstValueFrom(connector.listItems(SCOPE, 'recordings/'));
        expectGet('/years').flush({ years: [2026, 2025] });
        expect((await years).rows.map(r => r.id)).toEqual(['recordings/2026/', 'recordings/2025/']);

        const months = firstValueFrom(connector.listItems(SCOPE, 'trash/2026/'));
        const request = expectGet('/months');
        expect(request.request.params.get('year')).toBe('2026');
        expect(request.request.params.get('trash')).toBe('true');
        request.flush({ months: [{ month: 10, count: 2 }, { month: 3, count: 1 }] });
        const rows = (await months).rows;
        expect(rows.map(r => [r.id, r.name])).toEqual([['trash/2026/10/', '10'], ['trash/2026/03/', '03']]);
        expect((await months).folderPermission).toBe('READ');
    });

    it('pages a month by the backend\'s token, the first page answering for the folder', async () => {
        const first = firstValueFrom(connector.listItemsPage(SCOPE, 'recordings/2026/10/'));
        const request = expectGet('/meetings');
        expect(request.request.params.get('month')).toBe('10');
        expect(request.request.params.get('trash')).toBe('false');
        expect(request.request.params.has('pageToken')).toBe(false);
        request.flush({ meetings: [meeting()], nextPageToken: 'n1' });
        const page = await first;
        expect(page.rows.map(r => [r.id, r.name])).toEqual([[MEETING, '2026-10-20 14.00 Weekly sync']]);
        expect(page.nextToken).toBe('n1');
        expect(page.folderPermission).toBe('FULL');

        const second = firstValueFrom(connector.listItemsPage(SCOPE, 'recordings/2026/10/', { token: 'n1' }));
        const next = expectGet('/meetings');
        expect(next.request.params.get('pageToken')).toBe('n1');
        next.flush({ meetings: [] });
        expect((await second).nextToken).toBeUndefined();
        expect((await second).folderPermission).toBeUndefined();
    });

    it('drains every page in listItems', async () => {
        const all = firstValueFrom(connector.listItems(SCOPE, 'recordings/2026/10/'));
        expectGet('/meetings').flush({ meetings: [meeting()], nextPageToken: 'n1' });
        expectGet('/meetings').flush({ meetings: [meeting({ uuid: 'other', folderName: 'Other' })] });

        expect((await all).rows.map(r => r.name)).toEqual(['2026-10-20 14.00 Weekly sync', 'Other']);
    });

    it('lists a meeting\'s files by name, marking one Zoom has not finished', async () => {
        const rows = await openMeeting();

        expect(rows.map(r => r.id)).toEqual([
            recordingFileId(MEETING, 'Speaker view.mp4'),
            recordingFileId(MEETING, 'Transcript.vtt'),
            recordingFileId(MEETING, 'Audio.m4a'),
        ]);
        expect(rows[0].extension).toBe('mp4');
        expect(rows[2].name).toBe('Audio.m4a (processing)');
        expect(rows.every(r => r.permission === 'FULL')).toBe(true);
        expect(effectiveCapabilities(connector.capabilities(), connector.itemCapabilities(rows[2])).view).toBe(false);
        expect(effectiveCapabilities(connector.capabilities(), connector.itemCapabilities(rows[0])).view).toBe(true);
    });

    // Zoom lists a meeting it has just recorded, but answers 404 for it alone until it has processed it.
    it('says a meeting its month lists but Zoom will not read is still processing', async () => {
        const listing = firstValueFrom(connector.listItemsPage(SCOPE, MEETING));
        expectGet('/meeting').flush({ errorCode: 'ZoomRefused' }, { status: 404, statusText: 'Not Found' });
        const month = expectGet('/meetings');
        expect(month.request.params.get('trash')).toBe('false');
        month.flush({ meetings: [meeting()] });

        await expect(listing).rejects.toThrowError(/Zoom is still processing this recording/);
    });

    it('keeps Zoom\'s refusal when the month cannot be listed either', async () => {
        const listing = firstValueFrom(connector.listItemsPage(SCOPE, MEETING));
        expectGet('/meeting').flush({ errorCode: 'ZoomRefused' }, { status: 404, statusText: 'Not Found' });
        expectGet('/meetings').flush({}, { status: 502, statusText: 'Bad Gateway' });

        await expect(listing).rejects.toEqual(expect.objectContaining({ status: 404 }));
    });

    it('says so when a file of a meeting Zoom has not finished is opened', async () => {
        const read = firstValueFrom(connector.readFile(SCOPE, recordingFileId(MEETING, 'Audio.m4a')));
        expectGet('/meeting').flush({ errorCode: 'ZoomRefused' }, { status: 404, statusText: 'Not Found' });
        expectGet('/meetings').flush({ meetings: [meeting()] });

        await expect(read).rejects.toThrowError(/Zoom is still processing this recording/);
    });

    it('says a meeting its month no longer lists is gone', async () => {
        const listing = firstValueFrom(connector.listItemsPage(SCOPE, MEETING));
        expectGet('/meeting').flush({ errorCode: 'ZoomRefused' }, { status: 404, statusText: 'Not Found' });
        expectGet('/meetings').flush({ meetings: [] });

        await expect(listing).rejects.toThrowError(/no longer in Zoom/);
    });

    it('keeps unfinished files visible when browsing, and out of what a meeting download walks', async () => {
        const page = firstValueFrom(connector.listItemsPage(SCOPE, MEETING));
        expectGet('/meeting').flush(meeting());
        expect((await page).rows.map(r => r.name)).toContain('Audio.m4a (processing)');

        const all = firstValueFrom(connector.listItems(SCOPE, MEETING));
        expectGet('/meeting').flush(meeting());
        expect((await all).rows.map(r => r.name)).toEqual(['Speaker view.mp4', 'Transcript.vtt']);
    });

    it('answers a folder tree asking inside a meeting without a request', async () => {
        const page = await firstValueFrom(connector.listItemsPage(SCOPE, MEETING, { foldersOnly: true }));

        expect(page.rows).toEqual([]);
        expect(page.folderPermission).toBe('FULL');
    });

    it('offers delete under Recordings and restore under Trash, never on a year or month', () => {
        const caps = (id: string, isFolder: boolean) => effectiveCapabilities(connector.capabilities(), connector.itemCapabilities({ id, isFolder } as ExplorerItem));

        expect(caps(MEETING, true).delete).toBe(true);
        expect(caps(MEETING, true).restore).toBe(false);
        expect(caps(recordingFileId(TRASHED, 'Chat.txt'), false).restore).toBe(true);
        expect(caps(recordingFileId(TRASHED, 'Chat.txt'), false).delete).toBe(false);
        expect(caps('recordings/2026/', true).delete).toBe(false);
        expect(caps('recordings/2026/10/', true).copy).toBe(false);
        expect(caps(MEETING, true).copy).toBe(true);
        expect(connector.capabilities().trash).toBe(true);
        expect(connector.capabilities().write).toBe(false);
        expect(canDelete('FULL')).toBe(true);
    });

    it('names the meeting in the trail from what the listing remembered', async () => {
        const listing = firstValueFrom(connector.listItems(SCOPE, 'recordings/2026/10/'));
        expectGet('/meetings').flush({ meetings: [meeting()] });
        await listing;

        const chain = await firstValueFrom(connector.ancestors(SCOPE, MEETING));

        expect(chain.map(i => i.name)).toEqual(['me', 'Recordings', '2026', '10', '2026-10-20 14.00 Weekly sync']);
        expect(chain[4].displayPath).toBe('Recordings/2026/10/2026-10-20 14.00 Weekly sync');
    });

    it('asks for the meeting when the trail has not seen it, and falls back to its uuid', async () => {
        const chain = firstValueFrom(connector.ancestors(SCOPE, TRASHED));
        const request = expectGet('/meetings');
        expect(request.request.params.get('trash')).toBe('true');
        request.flush({ meetings: [] });

        expect((await chain).map(i => i.name)).toEqual(['me', 'Trash', '2026', '10', UUID]);
    });

    it('streams a file through the backend by its Zoom file id', async () => {
        await openMeeting();
        const text = firstValueFrom(connector.readFile(SCOPE, recordingFileId(MEETING, 'Transcript.vtt')));
        const request = expectGet('/file/content');
        expect(request.request.params.get('file')).toBe('f-vtt');
        expect(request.request.params.get('meeting')).toBe(UUID);
        request.flush(new Blob(['WEBVTT']));

        expect(new TextDecoder().decode((await text).bytes)).toBe('WEBVTT');
    });

    it('reads a head with a Range header', async () => {
        await openMeeting();
        const head = firstValueFrom(connector.readHead(SCOPE, recordingFileId(MEETING, 'Transcript.vtt'), 4));
        const request = expectGet('/file/content');
        expect(request.request.headers.get('Range')).toBe('bytes=0-3');
        request.flush(new Blob(['WEBVTT']));

        expect((await head).size).toBe(4);
    });

    it('streams media from the link the backend resolved', async () => {
        await openMeeting();
        const url = firstValueFrom(connector.streamingUrl(SCOPE, recordingFileId(MEETING, 'Speaker view.mp4')));
        const request = expectGet('/file/link');
        expect(request.request.params.get('file')).toBe('f-video');
        request.flush({ url: 'https://cdn.zoom.example/v.mp4?sig=1' });

        expect(await url).toBe('https://cdn.zoom.example/v.mp4?sig=1');
    });

    it('moves a file to the trash, and a whole meeting with one request', async () => {
        await openMeeting();
        const one = firstValueFrom(connector.delete(SCOPE, recordingFileId(MEETING, 'Speaker view.mp4')));
        const file = http.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/api/zoom/c1/file'));
        expect(file.request.params.get('file')).toBe('f-video');
        file.flush(null, { status: 204, statusText: 'No Content' });
        await one;

        const whole = lastValueFrom(connector.deletePrefix(SCOPE, MEETING).pipe(toArray()));
        const request = http.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/api/zoom/c1/meeting'));
        expect(request.request.params.get('meeting')).toBe(UUID);
        request.flush(null, { status: 204, statusText: 'No Content' });
        expect((await whole).length, 'emits exactly once').toBe(1);
    });

    it('refuses to trash anything outside a meeting under Recordings, without a request', async () => {
        await expect(firstValueFrom(connector.delete(SCOPE, 'recordings/2026/'))).rejects.toThrowError(UnsupportedByConnector);
        await expect(firstValueFrom(connector.deletePrefix(SCOPE, TRASHED))).rejects.toThrowError(UnsupportedByConnector);
    });

    it('never calls a file in the trash processing, nor leaves it out of the whole folder', async () => {
        const files = meeting().files.map(({ status, ...file }) => file);
        const page = firstValueFrom(connector.listItemsPage(SCOPE, TRASHED));
        expectGet('/meetings').flush({ meetings: [meeting({ files })] });
        const names = ['Speaker view.mp4', 'Transcript.vtt', 'Audio.m4a'];
        expect((await page).rows.map(r => r.name)).toEqual(names);

        const whole = firstValueFrom(connector.listItems(SCOPE, TRASHED));
        expectGet('/meetings').flush({ meetings: [meeting({ files })] });
        expect((await whole).rows.map(r => r.name)).toEqual(names);
    });

    it('reads a trashed meeting from its month\'s trash listing, on whichever page holds it', async () => {
        const listing = firstValueFrom(connector.listItemsPage(SCOPE, TRASHED));
        const first = expectGet('/meetings');
        expect(first.request.params.get('trash')).toBe('true');
        expect(first.request.params.get('month')).toBe('10');
        first.flush({ meetings: [meeting({ uuid: 'other' })], nextPageToken: 'p2' });
        const second = expectGet('/meetings');
        expect(second.request.params.get('pageToken')).toBe('p2');
        second.flush({ meetings: [meeting()] });

        expect((await listing).rows.map(r => r.name)).toContain('Transcript.vtt');
        http.expectNone(r => r.url.endsWith('/meeting'));
    });

    it('offers only Restore and Properties on what is in the trash', () => {
        const caps = (id: string, isFolder: boolean) => effectiveCapabilities(connector.capabilities(), connector.itemCapabilities({ id, isFolder } as ExplorerItem));
        const trashedFile = caps(recordingFileId(TRASHED, 'Speaker view.mp4'), false);
        const trashedMeeting = caps(TRASHED, true);

        for (const c of [trashedFile, trashedMeeting]) {
            expect(c.restore).toBe(true);
            expect(c.view).toBe(false);
            expect(c.download).toBe(false);
            expect(c.copy).toBe(false);
        }
        expect(trashedFile.properties).toBe(true);
        expect(caps(recordingFileId(MEETING, 'Speaker view.mp4'), false).download).toBe(true);
    });

    it('restores a trashed file by id, and a meeting without one', async () => {
        await openMeeting(TRASHED);
        const one = firstValueFrom(connector.restore(SCOPE, recordingFileId(TRASHED, 'Transcript.vtt')));
        const file = http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/zoom/c1/restore'));
        expect(file.request.params.get('file')).toBe('f-vtt');
        file.flush(null, { status: 204, statusText: 'No Content' });
        await one;

        const whole = firstValueFrom(connector.restore(SCOPE, TRASHED));
        const request = http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/zoom/c1/restore'));
        expect(request.request.params.has('file')).toBe(false);
        request.flush(null, { status: 204, statusText: 'No Content' });
        await whole;
    });

    it('walks a meeting\'s finished files for a folder copy, and refuses a month', async () => {
        const page = firstValueFrom(connector.listPaged(SCOPE, MEETING));
        expectGet('/meeting').flush(meeting());

        expect((await page).files.map(f => f.key)).toEqual([
            recordingFileId(MEETING, 'Speaker view.mp4'), recordingFileId(MEETING, 'Transcript.vtt'),
        ]);
        await expect(firstValueFrom(connector.listPaged(SCOPE, 'recordings/2026/10/'))).rejects.toThrowError(UnsupportedByConnector);
    });

    it('lists the users of the account as roots by email, every page', async () => {
        const roots = firstValueFrom(connector.listRoots('c1'));
        expectGet('/users').flush({ users: [{ id: 'u1', email: 'a@x', name: 'A' }], nextPageToken: 'p2' });
        const second = expectGet('/users');
        expect(second.request.params.get('pageToken')).toBe('p2');
        second.flush({ users: [{ id: 'u2', email: '', name: 'B' }, { id: 'me', email: 'c@x', name: 'C' }] });

        // The id stands in only where Zoom sent no email; a personal connection keeps 'me'.
        expect(await roots).toEqual(['a@x', 'u2', 'me']);
    });

    it('says to sign in again when the backend reports the grant revoked', async () => {
        const years = firstValueFrom(connector.listItems(SCOPE, 'recordings/'));
        expectGet('/years').flush({ errorCode: 'ZoomReauthorize' }, { status: 409, statusText: 'Conflict' });

        await expect(years).rejects.toBeInstanceOf(RecordingsReauthorizeRequired);
        await expect(years).rejects.toThrow(/Zoom needs you to sign in again/);
    });

    it('refuses the S3-shaped operations', async () => {
        await expect(firstValueFrom(connector.list(SCOPE, ''))).rejects.toThrowError(UnsupportedByConnector);
        await expect(firstValueFrom(connector.createFolder(SCOPE, '', 'x'))).rejects.toThrowError(UnsupportedByConnector);
        await expect(firstValueFrom(connector.share(SCOPE, 'x', 1))).rejects.toThrowError(UnsupportedByConnector);
    });
});
