import { HttpClientTestingModule, HttpTestingController, TestRequest } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { WebexConnector } from './webex.connector';
import { RecordingMeeting, RecordingsCompanyOff, RecordingsReauthorizeRequired } from '../recordings/recordings-api';
import { meetingFolderId, recordingFileId } from '../recordings/recording-id';
import { ConnectionScope } from '../../common/connection-scope';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { ExplorerItem } from '../../common/explorer-item';

const SCOPE: ConnectionScope = { connectionId: 'c1', rootId: 'me', connector: 'webex' };
const ID = '4f1c0e8a2b7d';
const RECORDING = meetingFolderId('recordings', 2026, 10, ID);
const TRASHED = meetingFolderId('trash', 2026, 10, ID);

function recording(over: Partial<RecordingMeeting> = {}): RecordingMeeting {
    return {
        uuid: ID, id: 0, topic: 'Design review', startTime: '2026-10-21T09:00:00Z', duration: 45,
        folderName: '2026-10-21 11.00 Design review', totalSize: 200,
        files: [
            { id: 'video', name: 'Recording.mp4', fileType: 'MP4', kind: 'VIDEO', size: 200, status: 'completed' },
            { id: 'audio', name: 'Audio.mp3', fileType: 'MP3', kind: 'AUDIO', size: 0, status: 'completed' },
            { id: 'transcript', name: 'Transcript.vtt', fileType: 'VTT', kind: 'TRANSCRIPT', size: 0,
                status: 'completed' },
        ],
        ...over,
    };
}

/** A month's listing, as the backend sends it: the video alone. */
const listed = () => recording({ files: recording().files.filter(f => f.kind === 'VIDEO') });

const item = (id: string, isFolder: boolean): ExplorerItem => ({ id, parentId: '', name: id, displayPath: id, isFolder, extension: '' });

describe('WebexConnector', () => {
    let connector: WebexConnector;
    let http: HttpTestingController;

    beforeEach(() => {
        TestBed.configureTestingModule({ imports: [HttpClientTestingModule] });
        connector = TestBed.inject(WebexConnector);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    const expect1 = (method: string, path: string): TestRequest => http.expectOne(r => r.method === method && r.url.endsWith(`/api/webex/c1${path}`));

    it('reads a recording\'s files from its details, not from the month\'s listing', async () => {
        const month = firstValueFrom(connector.listItemsPage(SCOPE, 'recordings/2026/10/'));
        expect1('GET', '/meetings').flush({ meetings: [listed()] });
        expect((await month).rows.map(r => r.id)).toEqual([RECORDING]);

        const folder = firstValueFrom(connector.listItemsPage(SCOPE, RECORDING));
        const details = expect1('GET', '/meeting');
        expect(details.request.params.get('meeting')).toBe(ID);
        details.flush(recording());
        const rows = (await folder).rows;
        expect(rows.map(r => r.name)).toEqual(['Recording.mp4', 'Audio.mp3', 'Transcript.vtt']);
        // A size Webex does not tell before the download is no size, not 0 bytes.
        expect(rows[1].size).toBeUndefined();
    });

    it('reads a file the listing did not name, from the details', async () => {
        const month = firstValueFrom(connector.listItemsPage(SCOPE, 'recordings/2026/10/'));
        expect1('GET', '/meetings').flush({ meetings: [listed()] });
        await month;

        const link = firstValueFrom(connector.streamingUrl(SCOPE, recordingFileId(RECORDING, 'Audio.mp3')));
        expect1('GET', '/meeting').flush(recording());
        const request = expect1('GET', '/file/link');
        expect(request.request.params.get('file')).toBe('audio');
        request.flush({ url: 'https://cdn.webex.test/a.mp3' });
        expect(await link).toBe('https://cdn.webex.test/a.mp3');
    });

    it('never answers a file from the month\'s listing, even one the listing named', async () => {
        const month = firstValueFrom(connector.listItemsPage(SCOPE, 'recordings/2026/10/'));
        expect1('GET', '/meetings').flush({ meetings: [listed()] });
        await month;

        // The video was in the listing, yet its link is asked of the details the listing left out.
        const link = firstValueFrom(connector.streamingUrl(SCOPE, recordingFileId(RECORDING, 'Recording.mp4')));
        expect1('GET', '/meeting').flush(recording());
        expect1('GET', '/file/link').flush({ url: 'https://cdn.webex.test/v.mp4' });
        expect(await link).toBe('https://cdn.webex.test/v.mp4');
    });

    it('shows a recycle-bin recording\'s files by name, not as processing', async () => {
        const bin = recording({ files: recording().files.map(f => ({ ...f, status: 'deleted' })) });
        const folder = firstValueFrom(connector.listItemsPage(SCOPE, TRASHED));
        const listing = expect1('GET', '/meetings');
        expect(listing.request.params.get('trash')).toBe('true');
        listing.flush({ meetings: [{ ...bin, files: bin.files.filter(f => f.kind === 'VIDEO') }] });

        const rows = (await folder).rows;
        expect(rows.map(r => r.name)).toEqual(['Recording.mp4']);
        // Unreadable in the bin all the same: Restore is what is left.
        expect(connector.itemCapabilities(rows[0]).view).toBe(false);
    });

    it('moves a whole recording to the recycle bin and back, never one file', async () => {
        const file = recordingFileId(RECORDING, 'Recording.mp4');
        expect(connector.itemCapabilities(item(file, false)).delete).toBe(false);
        expect(connector.itemCapabilities(item(RECORDING, true)).delete).toBe(true);
        expect(connector.itemCapabilities(item(recordingFileId(TRASHED, 'Recording.mp4'), false)).restore).toBe(false);
        expect(connector.itemCapabilities(item(TRASHED, true)).restore).toBe(true);

        await expect(firstValueFrom(connector.delete(SCOPE, file))).rejects.toThrowError(UnsupportedByConnector);

        const trashed = firstValueFrom(connector.delete(SCOPE, RECORDING), { defaultValue: undefined });
        const del = expect1('DELETE', '/meeting');
        expect(del.request.params.get('meeting')).toBe(ID);
        expect(del.request.params.has('file')).toBe(false);
        del.flush(null, { status: 204, statusText: 'No Content' });
        await trashed;

        const restored = firstValueFrom(connector.restore(SCOPE, TRASHED), { defaultValue: undefined });
        const post = expect1('POST', '/restore');
        expect(post.request.params.has('file')).toBe(false);
        post.flush(null, { status: 204, statusText: 'No Content' });
        await restored;
    });

    it('refuses in its own name', async () => {
        await expect(firstValueFrom(connector.createFolder(SCOPE, RECORDING, 'x'))).rejects.toEqual(expect.objectContaining({ connector: 'webex' }));
    });

    it('turns WebexReauthorize into the user-facing sign-in error', async () => {
        const years = firstValueFrom(connector.listItems(SCOPE, 'recordings/'));
        expect1('GET', '/years').flush({ errorCode: 'WebexReauthorize' }, { status: 409, statusText: 'Conflict' });
        await expect(years).rejects.toBeInstanceOf(RecordingsReauthorizeRequired);
        await expect(years).rejects.toThrow(/Webex needs you to sign in again/);
    });

    it('says a company connection is turned off on the server, not to sign in again', async () => {
        const years = firstValueFrom(connector.listItems(SCOPE, 'recordings/'));
        expect1('GET', '/years').flush({ errorCode: 'WebexCompanyOff' }, { status: 409, statusText: 'Conflict' });
        await expect(years).rejects.toBeInstanceOf(RecordingsCompanyOff);
        await expect(years).rejects.toThrow(/Enterprise feature/);
    });
});
