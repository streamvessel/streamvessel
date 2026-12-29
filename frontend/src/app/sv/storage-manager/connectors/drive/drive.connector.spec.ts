import type { Mock } from 'vitest';
import { NgZone } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { HttpEventType } from '@angular/common/http';
import { defer, firstValueFrom, Observable, of } from 'rxjs';
import { DriveConnector } from './drive.connector';
import { DriveAuthService } from './drive-auth.service';
import { CONNECTOR_METHODS } from '../testing/fake-connector';
import { NO_CAPABILITIES } from '../capabilities';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { ConnectionScope } from '../../common/connection-scope';
import { UploadingFile } from '../../service/dto/uploading-file';

const UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true';
const SESSION_URL = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=s1';

const SCOPE: ConnectionScope = { connectionId: 'drive:a@b.c', connector: 'drive', rootId: 'folder1' };

/** Everything the connector genuinely implements; the rest must refuse. */
const IMPLEMENTED = ['capabilities', 'itemCapabilities', 'releaseBatch', 'releaseAll',
    'upload', 'downloadStream'];

/** Optional on the port: a connector may leave these out entirely rather than refuse. */
const OPTIONAL = ['rename', 'openAsFolder', 'viewAs', 'streamingUrl', 'tabUrl', 'saveUrl', 'readHead', 'relativeRoot', 'createRoot', 'listItemsPage', 'restore',
    'diagnoseBrowserRead', 'allowBrowserRead', 'applyCorsRule', 'locationAddresses', 'uploadConcurrency',
    'uploadsQueued', 'copiesQueued', 'item', 'sameBucket', 'signsLinks',
    // Removing the folders a move emptied: Azure's alone.
    'removeEmptiedFolders',
    // A delete past the bin: This PC's alone.
    'deleteForGood',
    // A copy in parts: This PC reads spans, S3 writes parts; Drive does neither.
    'readRange', 'uploadParts',
    // Writing a link's bytes, and roots that overlap: This PC's alone.
    'saveFromUrl', 'holds', 'trashTakes', 'showInFolder', 'openWithDefault', 'moveFolder',
    'pinFolder', 'isPinnedRoot', 'unpinRoot', 'watchFolder', 'dragOut',
    // A file's history: S3's alone, and absent here, which is what makes Drive refuse it.
    'readVersioning', 'listVersions', 'restoreVersion', 'readVersion', 'versionStream', 'versionLink', 'versionHead',
    'versionProperties', 'readVersioningFacts', 'deleteVersion',
    // A bucket's history size: S3's alone too.
    'measureHistoryChunk'];

function uploadingFile(bytes = 'hello'): UploadingFile {
    const file = new File([bytes], 'notes.txt', { type: 'text/plain' });
    return {
        batchId: 'b1',
        storageDescriptor: SCOPE,
        key: 'notes.txt',
        parentId: 'folder1',
        fileHandle: { file, relativePath: '' } as any,
    };
}

describe('DriveConnector', () => {
    let connector: DriveConnector;
    let http: HttpTestingController;

    beforeEach(() => {
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [
                DriveConnector,
                { provide: DriveAuthService, useValue: { token: () => of('t1') } },
            ],
        });
        connector = TestBed.inject(DriveConnector);
        http = TestBed.inject(HttpTestingController);
    });

    it('offers no capability at all, because nothing browses Drive', () => {
        expect(connector.capabilities()).toEqual({ ...NO_CAPABILITIES, addRoot: false, write: true, editProperties: false, emptyFoldersVanish: false, stopFolderDelete: false });
    });

    // Driven off the shared list rather than a second copy of it: a method added to
    // Connector and missed here would otherwise be invisible.
    describe('refuses every operation it does not implement', () => {
        const refused = CONNECTOR_METHODS.filter(name => !IMPLEMENTED.includes(name) && !OPTIONAL.includes(name));

        refused.forEach(name => {
            it(`refuses ${name}`, () => {
                let error: Error;
                const result = (connector as any)[name](SCOPE, 'x', 'y', 'z') as Observable<unknown>;
                result.subscribe({ error: (err: Error) => error = err });

                expect(error instanceof UnsupportedByConnector).toBe(true);
                expect(error.message).toContain(name);
            });
        });

        it('covers everything outside the implemented set', () => {
            expect(refused.length).toBe(CONNECTOR_METHODS.length - IMPLEMENTED.length - OPTIONAL.length);
        });
    });

    it('has no createRoot, since it adds no roots', () => {
        expect((connector as any).createRoot).toBeUndefined();
    });

    it('has no rename', () => {
        expect((connector as any).rename).toBeUndefined();
    });

    describe('upload', () => {

        // Resumable is two requests: a metadata POST that opens a session, then the
        // bytes. A single-request test would pass against a broken implementation.
        it('opens a session, then sends the bytes to it', () => {
            connector.upload(SCOPE, uploadingFile()).subscribe();

            const open = http.expectOne(UPLOAD_URL);
            expect(open.request.method).toBe('POST');
            expect(open.request.body.parents).toEqual(['folder1']);
            expect(open.request.body.name).toBe('notes.txt');
            expect(open.request.headers.get('X-Upload-Content-Length')).toBe('5');
            open.flush(null, { headers: { Location: SESSION_URL } });

            const send = http.expectOne(SESSION_URL);
            expect(send.request.method).toBe('PUT');
        });

        // The PUT is subscribed outside the Angular zone -- inside it, each progress report
        // would be a change detection pass -- and the upload panel redraws on its readings by
        // itself, so they stay out there. The completion comes in.
        it('keeps readings outside the Angular zone and reports completion inside it', () => {
            const zone = TestBed.inject(NgZone);
            const seen: string[] = [];
            zone.run(() => connector.upload(SCOPE, uploadingFile(), () => seen.push(`reading:${NgZone.isInAngularZone()}`))
                .subscribe(event => seen.push(`${event.status}:${NgZone.isInAngularZone()}`)));
            http.expectOne(UPLOAD_URL).flush(null, { headers: { Location: SESSION_URL } });

            const send = http.expectOne(SESSION_URL);
            zone.runOutsideAngular(() => {
                send.event({ type: HttpEventType.UploadProgress, loaded: 2, total: 5 });
                send.flush({ id: 'newfile' });
            });

            expect(seen).toEqual(['reading:false', 'completed:true']);
        });

        // The upload queue asks from outside the zone; the token and the session are asked for
        // inside it, as before, and only the outcome goes back out.
        it('starts inside the zone for a caller outside it, and answers it out there', () => {
            const zone = TestBed.inject(NgZone);
            const auth = TestBed.inject(DriveAuthService);
            let tokenInZone: boolean | null = null;
            vi.spyOn(auth, 'token').mockReturnValue(defer(() => {
                tokenInZone = NgZone.isInAngularZone();
                return of('t1');
            }));
            const seen: string[] = [];
            zone.runOutsideAngular(() => connector.upload(SCOPE, uploadingFile())
                .subscribe(event => seen.push(`${event.status}:${NgZone.isInAngularZone()}`)));
            http.expectOne(UPLOAD_URL).flush(null, { headers: { Location: SESSION_URL } });
            http.expectOne(SESSION_URL).flush({ id: 'newfile' });

            expect(tokenInZone).toBe(true);
            expect(seen).toEqual(['completed:false']);
        });

        it('fails when Google opens no session', () => {
            let error: Error;
            connector.upload(SCOPE, uploadingFile()).subscribe({ error: (err: Error) => error = err });

            http.expectOne(UPLOAD_URL).flush(null);

            expect(error.message).toContain('upload session');
        });

        // flush() sends only a Response, so a progress assertion built on it passes
        // without ever executing the progress branch.
        it('reports progress while the bytes are in flight, then completion', () => {
            const seen: string[] = [];
            connector.upload(SCOPE, uploadingFile(), (loaded, total) => seen.push(`${loaded} of ${total}`))
                .subscribe(event => seen.push(event.status));
            http.expectOne(UPLOAD_URL).flush(null, { headers: { Location: SESSION_URL } });

            const send = http.expectOne(SESSION_URL);
            send.event({ type: HttpEventType.UploadProgress, loaded: 2, total: 5 });
            send.flush({ id: 'newfile' });

            expect(seen).toEqual(['2 of 5', 'completed']);
        });
    });
});

describe('DriveConnector — downloadStream', () => {
    let connector: DriveConnector;
    let auth: {
        token: () => Observable<string>;
        invalidate: Mock;
    };
    let fetchSpy: Mock;

    beforeEach(() => {
        auth = { token: () => of('t1'), invalidate: vi.fn() };
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [DriveConnector, { provide: DriveAuthService, useValue: auth }],
        });
        connector = TestBed.inject(DriveConnector);
        fetchSpy = vi.spyOn(window, 'fetch').mockImplementation(() => undefined);
    });

    const settle = () => new Promise(resolve => setTimeout(resolve, 0));

    it('reads the file media with the bearer token', async () => {
        fetchSpy.mockResolvedValue(new Response(new Blob(['hi']).stream()));

        await firstValueFrom(connector.downloadStream(SCOPE, 'f 1'));

        const [url, init] = vi.mocked(fetchSpy).mock.lastCall as [
            string,
            RequestInit
        ];
        expect(url).toBe('https://www.googleapis.com/drive/v3/files/f%201?alt=media&supportsAllDrives=true');
        expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer t1');
    });

    it('drops the cached token when Drive answers 401', async () => {
        fetchSpy.mockResolvedValue(new Response('no', { status: 401 }));

        await firstValueFrom(connector.downloadStream(SCOPE, 'f1')).catch(e => e);

        expect(auth.invalidate).toHaveBeenCalled();
    });

    it('aborts the fetch when unsubscribed before the response arrives', async () => {
        let signal!: AbortSignal;
        fetchSpy.mockImplementation((_url: string, init: RequestInit) => {
            signal = init.signal!;
            return new Promise<Response>(() => { });
        });

        const sub = connector.downloadStream(SCOPE, 'f1').subscribe();
        await settle();
        sub.unsubscribe();

        expect(signal.aborted).toBe(true);
    });

    // RxJS runs a teardown on complete() as well as on unsubscribe, so an unguarded
    // abort kills the body the relay is about to read -- every import would fail.
    it('does not abort once the body has been delivered', async () => {
        let signal!: AbortSignal;
        fetchSpy.mockImplementation((_url: string, init: RequestInit) => {
            signal = init.signal!;
            return Promise.resolve(new Response(new Blob(['hi']).stream()));
        });

        const stream = await firstValueFrom(connector.downloadStream(SCOPE, 'f1'));

        expect(signal.aborted).toBe(false);
        expect(await new Response(stream).text()).toBe('hi');
    });
    // The copy relay reads from outside the zone; the sign-in is asked for inside it, and the
    // body goes back out, so its chunks are no change detection passes.
    it('starts inside the zone for a caller outside it, and answers it out there', async () => {
        const zone = TestBed.inject(NgZone);
        let tokenInZone: boolean | null = null;
        auth.token = () => defer(() => {
            tokenInZone = NgZone.isInAngularZone();
            return of('t1');
        });
        fetchSpy.mockResolvedValue(new Response(new Blob(['hi']).stream()));

        const deliveredInZone = await new Promise<boolean>((resolve, reject) => zone.runOutsideAngular(() => connector.downloadStream(SCOPE, 'f1').subscribe({ next: () => resolve(NgZone.isInAngularZone()), error: reject })));

        expect(tokenInZone).toBe(true);
        expect(deliveredInZone).toBe(false);
    });
});
