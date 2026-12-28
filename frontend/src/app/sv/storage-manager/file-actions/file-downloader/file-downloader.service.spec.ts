import type { Mock, MockedObject } from 'vitest';
import { NgZone } from '@angular/core';
import { Observable, of, Subject, Subscription, throwError } from 'rxjs';
import { FileDownloaderService, LARGE_READ_BYTES } from './file-downloader.service';
import { LargeFilePrompt } from './large-file-prompt.component';
import { Connector } from '../../connectors/connector';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { AnalyticsService } from '../../../../service/analytics.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { ConnectionTypeResolver } from '../../service/connection-type-resolver';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { ConnectionScope, storageRef } from '../../common/connection-scope';
import { FolderDeletions } from '../delete-object/folder-deletions.service';
import { ExplorerItem } from '../../common/explorer-item';
import { spyObj } from '../../../../../testing/spy-obj';
import { DefaultApp } from '../../../../service/runtime/default-app';
import { DownloadsFolder } from '../../../../service/runtime/downloads-folder';
import { SaveFilePicker } from './save-file-picker';
import { environment } from '../../../../../environments/environment';

describe('FileDownloaderService', () => {
    let s3Service: MockedObject<Connector>;
    let analyticsService: MockedObject<AnalyticsService>;
    let appMessages: MockedObject<AppMessagesService>;
    let types: MockedObject<ConnectionTypeResolver>;
    let zone: NgZone;
    let svc: FileDownloaderService;
    let deletions: FolderDeletions;
    let downloadsFolder: MockedObject<DownloadsFolder>;
    let savePicker: MockedObject<SaveFilePicker>;
    let largeFile: MockedObject<LargeFilePrompt>;
    let defaultApp: MockedObject<DefaultApp>;

    beforeEach(() => {
        zone = new NgZone({ enableLongStackTrace: false });
        s3Service = fakeConnector();
        analyticsService = spyObj<AnalyticsService>('AnalyticsService', ['trackFileDownload']);
        appMessages = spyObj<AppMessagesService>('AppMessagesService', ['showError', 'showInfo', 'showSuccess']);
        types = spyObj<ConnectionTypeResolver>('ConnectionTypeResolver', ['typeOf']);
        deletions = new FolderDeletions();
        downloadsFolder = spyObj<DownloadsFolder>('DownloadsFolder', ['prepare', 'save'], { available: true });
        savePicker = spyObj<SaveFilePicker>('SaveFilePicker', ['pick'], { available: true });
        largeFile = spyObj<LargeFilePrompt>('LargeFilePrompt', ['ask']);
        defaultApp = spyObj<DefaultApp>('DefaultApp', ['open'], { available: true });
        svc = new FileDownloaderService(fakeRegistry(s3Service), analyticsService, appMessages, types, zone, deletions,
            downloadsFolder, savePicker, largeFile, defaultApp);
    });

    it('downloads nothing from a folder whose delete is running, and says why', () => {
        const scope: ConnectionScope = { connectionId: 'cid-1', rootId: 'b' };
        const team = { id: 'team/', name: 'team', isFolder: true } as ExplorerItem;
        deletions.start(storageRef(scope), team);
        const emitted: unknown[] = [];
        const sub = svc.downloads().subscribe(e => emitted.push(e));

        svc.download({ storageDescriptor: scope, key: 'team/a.txt', name: 'a.txt' });

        expect(appMessages.showInfo).toHaveBeenCalledTimes(1);

        expect(appMessages.showInfo).toHaveBeenCalledWith('team is being deleted. Try again once it has finished.');
        expect(types.typeOf).not.toHaveBeenCalled();
        expect(emitted).toEqual([]);
        sub.unsubscribe();
        deletions.end(storageRef(scope), team);
    });

    describe('downloads', () => {
        const desc: ConnectionScope = { connectionId: 'cid-1', rootId: 'b' };

        it('hands an account connection a presigned link instead', () => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.cloud));
            s3Service.mediaUrl.mockReturnValue(of({ presignedLink: 'https://signed/a.txt' }));
            const emitted: any[] = [];

            const sub = svc.downloads().subscribe(e => emitted.push(e));
            svc.download({ storageDescriptor: desc, key: 'a.txt', name: 'a.txt' });

            expect(emitted).toEqual([{ downloadFileName: 'a.txt', downloadUrl: 'https://signed/a.txt' }]);
            expect(s3Service.downloadStream).not.toHaveBeenCalled();
            expect(downloadsFolder.save).not.toHaveBeenCalled();
            sub.unsubscribe();
        });

        // A selection asks for several at once: switching cancelled all but the last.
        it('lets a download asked for while another is pending finish too', () => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.cloud));
            const first = new Subject<{
                presignedLink: string;
            }>();
            s3Service.mediaUrl.mockReturnValueOnce(first).mockReturnValueOnce(of({ presignedLink: 'https://signed/b.txt' }));
            const emitted: string[] = [];

            const sub = svc.downloads().subscribe(e => emitted.push((e as any).downloadFileName));
            svc.download({ storageDescriptor: desc, key: 'a.txt', name: 'a.txt' });
            svc.download({ storageDescriptor: desc, key: 'b.txt', name: 'b.txt' });
            first.next({ presignedLink: 'https://signed/a.txt' });

            expect(emitted).toEqual(['b.txt', 'a.txt']);
            sub.unsubscribe();
        });

        it('reports a failure and stays alive for the next download', () => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.cloud));
            s3Service.mediaUrl.mockReturnValue(throwError(() => new Error('nope')));

            const sub = svc.downloads().subscribe();
            svc.download({ storageDescriptor: desc, key: 'first.txt', name: 'first.txt' });
            expect(appMessages.showError).toHaveBeenCalledTimes(1);

            s3Service.mediaUrl.mockReturnValue(of({ presignedLink: 'https://signed/second.txt' }));
            svc.download({ storageDescriptor: desc, key: 'second.txt', name: 'second.txt' });

            expect(s3Service.mediaUrl).toHaveBeenCalledWith(desc, 'second.txt');
            sub.unsubscribe();
        });

        // Without defer(), a synchronous throw bypasses catchError entirely.
        it('survives a synchronous throw while choosing the transport', () => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.local));

            const sub = svc.downloads().subscribe();
            svc.download({ storageDescriptor: undefined, key: 'first.txt', name: 'first.txt' } as any);

            expect(appMessages.showError).toHaveBeenCalled();

            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.cloud));
            s3Service.mediaUrl.mockReturnValue(of({ presignedLink: 'https://signed/second.txt' }));
            svc.download({ storageDescriptor: { connectionId: 'c' } as any, key: 'second.txt', name: 'second.txt' });

            expect(s3Service.mediaUrl).toHaveBeenCalledTimes(1);

            sub.unsubscribe();
        });
    });

    // The browser fetches the storage's own link, so nothing passes through the page.
    describe('from a connection this device holds', () => {
        const desc: ConnectionScope = { connectionId: 'cid-1', rootId: 'b', connector: 's3' } as ConnectionScope;
        const LINK = 'https://s3.example.com/b/a.txt?X-Amz-Signature=s';
        let emitted: { downloadFileName: string; downloadUrl: string }[];
        let fetched: Mock<typeof fetch>;
        let sub: Subscription;

        beforeEach(() => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.local));
            s3Service.saveUrl.mockReturnValue(of(LINK));
            s3Service.downloadStream.mockImplementation(() => of(new Blob(['the bytes']).stream()));
            fetched = vi.spyOn(window, 'fetch').mockResolvedValue(answer(200, 'attachment; filename="a.txt"')) as any;
            emitted = [];
            sub = zone.run(() => svc.downloads().subscribe(e => emitted.push(e)));
        });

        afterEach(() => sub.unsubscribe());

        const answer = (status: number, disposition?: string) =>
            new Response('x', { status, headers: disposition ? { 'Content-Disposition': disposition } : {} });
        /** The page read the file itself: the one link emitted is an object URL of its bytes. */
        const expectReadByThePage = async () => {
            await vi.waitFor(() => expect(emitted).toHaveLength(1));
            expect(emitted[0].downloadFileName).toBe('a.txt');
            expect(emitted[0].downloadUrl).toMatch(/^blob:/);
            const saved = await new Promise(resolve => {
                const request = new XMLHttpRequest();
                request.open('GET', emitted[0].downloadUrl);
                request.onload = () => resolve(request.responseText);
                request.send();
            });
            URL.revokeObjectURL(emitted[0].downloadUrl);
            expect(saved).toBe('the bytes');
        };
        const download = () => zone.run(() => svc.download({ storageDescriptor: desc, key: 'a.txt', name: 'a.txt' }));

        it('hands the browser the storage\'s link, with no dialog and no permission', async () => {
            download();
            await vi.waitFor(() => expect(emitted).toEqual([{ downloadFileName: 'a.txt', downloadUrl: LINK }]));

            expect(fetched.mock.calls[0][0]).toBe(LINK);
            expect((fetched.mock.calls[0][1] as RequestInit).signal.aborted, 'the check reads no body').toBe(true);
            expect(s3Service.downloadStream).not.toHaveBeenCalled();
            expect(savePicker.pick).not.toHaveBeenCalled();
            expect(downloadsFolder.prepare).not.toHaveBeenCalled();
            expect(analyticsService.trackFileDownload).toHaveBeenCalledExactlyOnceWith('s3');
        });

        // A click on any of these would save the wrong bytes, or replace the app.
        const REFUSALS: [string, () => Promise<Response>][] = [
            ['refuses signed links', async () => answer(403)],
            ['ignores the wish for an attachment', async () => answer(200)],
            ['answers it inline', async () => answer(200, 'inline; filename="attachment"')],
            ['cannot be reached that way', () => Promise.reject(new TypeError('Failed to fetch'))],
        ];
        for (const [what, respond] of REFUSALS) {
            it(`reads the file itself when the storage ${what}`, async () => {
                fetched.mockImplementation(respond);

                download();
                await expectReadByThePage();
            });
        }

        it('reads a file that has no link, and checks nothing', async () => {
            s3Service.saveUrl.mockReturnValue(of(undefined));

            download();
            await expectReadByThePage();

            expect(fetched).not.toHaveBeenCalled();
        });

        // Raised outside, the notice is not drawn until something else redraws the page.
        it('says a slow read is running, inside the Angular zone', async () => {
            s3Service.saveUrl.mockReturnValue(of(undefined));
            s3Service.downloadStream.mockReturnValue(new Subject<any>());
            let inZone: boolean | undefined;
            appMessages.showInfo.mockImplementation(() => { inZone = NgZone.isInAngularZone(); });

            download();
            await vi.waitFor(() => expect(appMessages.showInfo).toHaveBeenCalledExactlyOnceWith('Downloading a.txt…'), 3000);

            expect(inZone).toBe(true);
        });

        describe('a large file with no usable link', () => {
            const target = environment.target;
            const large = (size?: number) =>
                zone.run(() => svc.download({ storageDescriptor: desc, key: 'big.iso', name: 'big.iso', size }));

            beforeEach(() => {
                environment.target = 'extension';
                s3Service.saveUrl.mockReturnValue(of(undefined));
                savePicker.pick.mockResolvedValue(undefined);
            });
            afterEach(() => { environment.target = target; });

            it('is offered Save as, in the Angular zone, and is not read', async () => {
                let inZone: boolean | undefined;
                largeFile.ask.mockImplementation(async () => { inZone = NgZone.isInAngularZone(); return 'saveAs'; });

                large(LARGE_READ_BYTES + 1);
                await vi.waitFor(() => expect(savePicker.pick).toHaveBeenCalledExactlyOnceWith('big.iso'));

                expect(largeFile.ask).toHaveBeenCalledExactlyOnceWith('big.iso', LARGE_READ_BYTES + 1);
                expect(inZone).toBe(true);
                expect(s3Service.downloadStream).not.toHaveBeenCalled();
                expect(emitted).toEqual([]);
            });

            it('is read when the user downloads it anyway', async () => {
                largeFile.ask.mockResolvedValue('download');

                large(LARGE_READ_BYTES + 1);
                await vi.waitFor(() => expect(emitted).toHaveLength(1));

                URL.revokeObjectURL(emitted[0].downloadUrl);
                expect(savePicker.pick).not.toHaveBeenCalled();
            });

            it('is left alone when the question is closed, and the next download still works', async () => {
                largeFile.ask.mockResolvedValue('cancel');
                large(LARGE_READ_BYTES + 1);
                await vi.waitFor(() => expect(largeFile.ask).toHaveBeenCalled());
                await new Promise(resolve => setTimeout(resolve, 0));
                expect(s3Service.downloadStream).not.toHaveBeenCalled();
                expect(savePicker.pick).not.toHaveBeenCalled();
                expect(analyticsService.trackFileDownload).not.toHaveBeenCalled();

                download();
                await expectReadByThePage();
            });

            it('is not asked about when it has a link', async () => {
                s3Service.saveUrl.mockReturnValue(of(LINK));

                large(LARGE_READ_BYTES + 1);
                await vi.waitFor(() => expect(emitted.map(e => e.downloadUrl)).toEqual([LINK]));

                expect(largeFile.ask).not.toHaveBeenCalled();
            });

            for (const [what, size, dialog] of [
                ['at the limit', LARGE_READ_BYTES, true],
                ['of unknown size', undefined, true],
                ['in a browser with no save dialog', LARGE_READ_BYTES + 1, false],
            ] as const) {
                it(`is read without a question ${what}`, async () => {
                    (savePicker as any).available = dialog;

                    large(size);
                    await vi.waitFor(() => expect(emitted).toHaveLength(1));

                    URL.revokeObjectURL(emitted[0].downloadUrl);
                    expect(largeFile.ask).not.toHaveBeenCalled();
                });
            }
        });

        it('reports a file that cannot be read either', async () => {
            fetched.mockResolvedValue(answer(404));
            s3Service.downloadStream.mockReturnValue(throwError(() => new Error('no such file')));

            download();
            await vi.waitFor(() => expect(appMessages.showError).toHaveBeenCalledWith(
                expect.objectContaining({ message: 'no such file' }), 'Download failed'));

            expect(emitted).toEqual([]);
            expect(analyticsService.trackFileDownload).not.toHaveBeenCalled();
        });
    });

    describe('where Save as is offered', () => {
        const target = environment.target;
        const device: ConnectionScope = { connectionId: 'c', rootId: 'b' };
        beforeEach(() => { environment.target = 'extension'; });
        afterEach(() => { environment.target = target; });

        it('is the extension, for a connection this device holds, in a browser with the dialog', () => {
            expect(svc.savesAs(device)).toBe(true);
            // The page may not read an account connection's bucket without a grant.
            expect(svc.savesAs({ ...device, accountConnection: true })).toBe(false);
            // A workspace saved before `accountConnection` existed.
            expect(svc.savesAs({ ...device, canManageAccess: true })).toBe(false);
            environment.target = 'web';
            expect(svc.savesAs(device)).toBe(false);
            environment.target = 'extension';
            (savePicker as any).available = false;
            expect(svc.savesAs(device)).toBe(false);
        });
    });

    // The page writes these itself, into the file the save dialog gave.
    describe('saveAs', () => {
        const desc: ConnectionScope = { connectionId: 'cid-1', rootId: 'b', connector: 's3' } as ConnectionScope;
        let folder: FileSystemDirectoryHandle;
        let picked: FileSystemFileHandle;

        // The browser's private folder: real files on disk, with no dialog to reach them.
        beforeEach(async () => {
            const root = await navigator.storage.getDirectory();
            folder = await root.getDirectoryHandle('file-downloader-spec', { create: true });
            picked = await folder.getFileHandle('picked.txt', { create: true });
            savePicker.pick.mockResolvedValue(picked);
        });

        afterEach(async () => {
            const root = await navigator.storage.getDirectory();
            await root.removeEntry('file-downloader-spec', { recursive: true });
        });

        const saveAs = (name = 'a.txt') => zone.run(() => svc.saveAs({ storageDescriptor: desc, key: name, name }));
        const names = async (): Promise<string[]> => {
            const found: string[] = [];
            for await (const name of (folder as any).keys()) { found.push(name); }
            return found;
        };

        it('streams the file into the one the user picked, and says so', async () => {
            s3Service.downloadStream.mockReturnValue(of(new Blob(['the bytes']).stream()));

            saveAs('a:b.txt');
            await vi.waitFor(() => expect(appMessages.showSuccess).toHaveBeenCalledWith('Saved picked.txt'));

            expect(await (await picked.getFile()).text()).toBe('the bytes');
            expect(savePicker.pick).toHaveBeenCalledWith('a_b.txt');
            expect(analyticsService.trackFileDownload).toHaveBeenCalledWith('s3');
            // Nothing is read whole, and nothing leaves through another page.
            expect(s3Service.mediaUrl).not.toHaveBeenCalled();
            expect(downloadsFolder.save).not.toHaveBeenCalled();
        });

        it('reads no further than the disk has taken, so a large file is never held in memory', async () => {
            const CHUNK = 64 * 1024;
            let pulled = 0;
            let written = 0;
            let ahead = 0;
            const source = new ReadableStream<Uint8Array>({
                pull: controller => {
                    if (pulled === 100) { controller.close(); return; }
                    pulled++;
                    ahead = Math.max(ahead, pulled - written);
                    controller.enqueue(new Uint8Array(CHUNK));
                },
            });
            const slowDisk = new WritableStream({ write: async () => {
                await new Promise(resolve => setTimeout(resolve, 0));
                written++;
            } });
            vi.spyOn(picked, 'createWritable').mockResolvedValue(slowDisk as FileSystemWritableFileStream);
            s3Service.downloadStream.mockReturnValue(of(source));

            saveAs();
            await vi.waitFor(() => expect(appMessages.showSuccess).toHaveBeenCalled());

            expect(written).toBe(100);
            expect(ahead).toBeLessThan(5);
        });

        it('asks for nothing from a folder whose delete is running, and says why', () => {
            const team = { id: 'team/', name: 'team', isFolder: true } as ExplorerItem;
            deletions.start(storageRef(desc), team);

            saveAs('team/a.txt');

            expect(savePicker.pick).not.toHaveBeenCalled();
            expect(appMessages.showInfo).toHaveBeenCalledWith('team is being deleted. Try again once it has finished.');
            deletions.end(storageRef(desc), team);
        });

        it('asks where before it opens the file, and opens nothing when the dialog is closed', async () => {
            savePicker.pick.mockResolvedValue(undefined);

            saveAs();
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(s3Service.downloadStream).not.toHaveBeenCalled();
            expect(appMessages.showError).not.toHaveBeenCalled();
        });

        it('pumps the bytes outside the Angular zone, and reports inside it', async () => {
            let pumpedInZone: boolean | undefined;
            let reportedInZone: boolean | undefined;
            s3Service.downloadStream.mockImplementation(() => {
                pumpedInZone = NgZone.isInAngularZone();
                return of(new Blob(['x']).stream());
            });
            appMessages.showSuccess.mockImplementation(() => { reportedInZone = NgZone.isInAngularZone(); });

            saveAs();
            await vi.waitFor(() => expect(appMessages.showSuccess).toHaveBeenCalled());

            expect(pumpedInZone).toBe(false);
            expect(reportedInZone).toBe(true);
        });

        it('reports a read that stops part-way, and leaves no empty file behind', async () => {
            let chunks = 0;
            s3Service.downloadStream.mockReturnValue(of(new ReadableStream({
                pull: controller => {
                    if (chunks++ === 3) { controller.error(new Error('connection lost')); return; }
                    controller.enqueue(new Uint8Array(1024));
                },
            })));

            saveAs();
            await vi.waitFor(() => expect(appMessages.showError).toHaveBeenCalledWith(
                expect.objectContaining({ message: 'connection lost' }), 'Download failed'));

            expect(await names()).toEqual([]);
            expect(appMessages.showSuccess).not.toHaveBeenCalled();
            expect(analyticsService.trackFileDownload).not.toHaveBeenCalled();
        });

        it('reports a disk that refuses the bytes, and lets the connection go', async () => {
            const cancel = vi.fn();
            vi.spyOn(picked, 'createWritable').mockRejectedValue(new Error('disk full'));
            s3Service.downloadStream.mockReturnValue(of(new ReadableStream({ cancel })));

            saveAs();
            await vi.waitFor(() => expect(appMessages.showError).toHaveBeenCalledWith(
                expect.objectContaining({ message: 'disk full' }), 'Download failed'));

            expect(cancel).toHaveBeenCalled();
        });
    });

    // One file goes through DownloadsFolder, by the link a selection of several takes.
    describe('on desktop', () => {
        const desc: ConnectionScope = { connectionId: 'cid-1', rootId: 'b', connector: 's3' } as ConnectionScope;
        const target = environment.target;
        const settle = () => new Promise(resolve => setTimeout(resolve, 0));

        beforeEach(() => { environment.target = 'desktop'; });
        afterEach(() => { environment.target = target; });

        it('opens a copy with the default program, by the same link, and says it is a copy', () => {
            s3Service.streamingUrl.mockReturnValue(of('https://s3.example.com/b/a.png'));
            defaultApp.open.mockReturnValue(of(undefined));
            const onProgress = vi.fn();

            svc.openWithDefaultApp({ storageDescriptor: desc, key: 'a.png', name: 'a.png' }, onProgress).subscribe();

            expect(defaultApp.open).toHaveBeenCalledWith('https://s3.example.com/b/a.png', 'a.png', onProgress);
            expect(appMessages.showInfo).toHaveBeenCalledWith('Opened a copy of a.png. Changes to it are not saved to your storage.');
        });

        it('reads a file with no link first, saying how much, and says why the program did not open', async () => {
            const refused = new Error('No application is associated');
            s3Service.streamingUrl.mockReturnValue(of(undefined));
            s3Service.downloadStream.mockReturnValue(of(new Blob(['12345']).stream()));
            defaultApp.open.mockReturnValue(throwError(() => refused));
            const read: number[] = [];

            svc.openWithDefaultApp({ storageDescriptor: desc, key: 'b.zip!/a.png', name: 'a.png' }, n => read.push(n)).subscribe();
            await vi.waitFor(() => expect(appMessages.showError).toHaveBeenCalledWith(refused, 'Could not open a.png'));

            expect(read.at(-1)).toBe(5);
            const [source, name] = defaultApp.open.mock.calls[0];
            expect(await (source as Blob).text()).toBe('12345');
            expect(name).toBe('a.png');
        });

        it('stops the copy when it is cancelled', () => {
            const stopped = vi.fn();
            s3Service.streamingUrl.mockReturnValue(of('https://s3.example.com/b/a.png'));
            defaultApp.open.mockReturnValue(new Observable(() => stopped));

            svc.openWithDefaultApp({ storageDescriptor: desc, key: 'a.png', name: 'a.png' }).subscribe().unsubscribe();

            expect(stopped).toHaveBeenCalledTimes(1);
            expect(appMessages.showInfo).not.toHaveBeenCalled();
        });

        it('hands main the link the connector streams from, and says where the file went', async () => {
            s3Service.streamingUrl.mockReturnValue(of('https://s3.example.com/b/dir/a:b.txt?X-Amz-Signature=s'));
            downloadsFolder.save.mockResolvedValue(undefined);
            const emitted: unknown[] = [];

            const sub = svc.downloads().subscribe(e => emitted.push(e));
            svc.download({ storageDescriptor: desc, key: 'dir/a:b.txt', name: 'a:b.txt' });
            await settle();

            expect(s3Service.streamingUrl).toHaveBeenCalledWith(desc, 'dir/a:b.txt');
            expect(downloadsFolder.save).toHaveBeenCalledWith('https://s3.example.com/b/dir/a:b.txt?X-Amz-Signature=s', 'a_b.txt');
            expect(s3Service.downloadStream).not.toHaveBeenCalled();
            // The link does not depend on where the connection is kept.
            expect(types.typeOf).not.toHaveBeenCalled();
            expect(appMessages.showSuccess).toHaveBeenCalledWith('Saved a:b.txt to Downloads');
            expect(analyticsService.trackFileDownload).toHaveBeenCalledWith('s3');
            // Nothing for the component's anchor to click.
            expect(emitted).toEqual([]);
            sub.unsubscribe();
        });

        // WebDAV, GitHub and an archive's entry have no plain link: mediaUrl reads them into one.
        it('falls back to the in-memory link where there is no other, and releases it once saved', async () => {
            s3Service.streamingUrl.mockReturnValue(of(undefined));
            const blobLink = URL.createObjectURL(new Blob(['bytes']));
            s3Service.mediaUrl.mockReturnValue(of({ presignedLink: blobLink }));
            downloadsFolder.save.mockResolvedValue(undefined);
            const revoke = vi.spyOn(URL, 'revokeObjectURL');

            const sub = svc.downloads().subscribe();
            svc.download({ storageDescriptor: desc, key: 'a.txt', name: 'a.txt' });
            await settle();

            expect(downloadsFolder.save).toHaveBeenCalledWith(blobLink, 'a.txt');
            expect(revoke).toHaveBeenCalledWith(blobLink);
            sub.unsubscribe();
        });

        it('reports a save main refused, and stays alive for the next download', async () => {
            s3Service.streamingUrl.mockReturnValue(of('https://signed/a.txt'));
            downloadsFolder.save.mockRejectedValueOnce(new Error('The download failed (HTTP 403).'))
                .mockResolvedValueOnce(undefined);

            const sub = svc.downloads().subscribe();
            svc.download({ storageDescriptor: desc, key: 'a.txt', name: 'a.txt' });
            await settle();
            expect(appMessages.showError).toHaveBeenCalledTimes(1);
            expect(appMessages.showSuccess).not.toHaveBeenCalled();

            svc.download({ storageDescriptor: desc, key: 'b.txt', name: 'b.txt' });
            await settle();
            expect(appMessages.showSuccess).toHaveBeenCalledWith('Saved b.txt to Downloads');
            sub.unsubscribe();
        });
    });
});
