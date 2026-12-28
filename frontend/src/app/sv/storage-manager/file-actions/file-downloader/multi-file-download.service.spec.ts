import type { Mock, MockedObject } from 'vitest';
import { NgZone } from '@angular/core';
import { Confirmation, ConfirmationService, ConfirmEventType, MessageService } from 'primeng/api';
import { defer, of, throwError } from 'rxjs';
import { MultiFileDownloadService, numbered, numberedFolder, SEPARATE_DOWNLOADS_UNASKED } from './multi-file-download.service';
import { localName } from './local-name';
import { FileDownloaderService } from './file-downloader.service';
import { DirectoryPicker } from './directory-picker';
import { DownloadsFolder } from '../../../../service/runtime/downloads-folder';
import { Connector } from '../../connectors/connector';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { ActionOverlayService } from '../action-overlay.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { ExplorerItem } from '../../common/explorer-item';
import { ConnectionScope, storageRef } from '../../common/connection-scope';
import { FolderDeletions } from '../delete-object/folder-deletions.service';
import { BrowserReadBlocked } from '../../common/cors-remedy/browser-read-blocked';
import { CorsPausePrompt } from '../../common/cors-remedy/cors-pause.component';
import { expectCalledBefore } from '../../../../../testing/call-order';
import { spyObj } from '../../../../../testing/spy-obj';

const SD: ConnectionScope = { connectionId: 'c1', rootId: 'b' };

function file(name: string): ExplorerItem {
    return { id: `docs/${name}`, parentId: 'docs/', name, displayPath: `docs/${name}`, isFolder: false, extension: 'txt' };
}

const folderItem: ExplorerItem = { id: 'docs/sub/', parentId: 'docs/', name: 'sub', displayPath: 'docs/sub/', isFolder: true, extension: '' };

/** A folder the File System Access API would hand back, holding what was written into it. */
class FakeFolder {
    readonly written = new Map<string, string>();
    /** What a listing of the folder shows: an entry appears when its handle is made, not on close. */
    readonly entries = new Set<string>();
    /** Whether each file was opened from inside the Angular zone. The chunks themselves cannot
     *  tell: the browser's stream machinery calls `write` with no zone at all. */
    readonly opensInZone: boolean[] = [];

    readonly dirs = new Map<string, FakeFolder>();

    constructor(readonly name: string, existing: string[] = [], existingDirs: string[] = []) {
        existing.forEach(e => this.entries.add(e));
        existingDirs.forEach(d => this.dirs.set(d, new FakeFolder(d)));
    }

    async getDirectoryHandle(name: string, options?: {
        create?: boolean;
    }): Promise<FileSystemDirectoryHandle> {
        if (this.entries.has(name)) {
            throw new DOMException('a file', 'TypeMismatchError');
        }
        if (!this.dirs.has(name)) {
            if (!options?.create) {
                throw new DOMException('missing', 'NotFoundError');
            }
            this.dirs.set(name, new FakeFolder(name));
        }
        return this.dirs.get(name).asHandle();
    }

    /** Every file below this folder by its path, and every folder as `path/`. */
    tree(prefix = ''): string[] {
        return [
            ...[...this.written.keys()].map(name => prefix + name),
            ...[...this.dirs.values()].flatMap(d => [`${prefix}${d.name}/`, ...d.tree(`${prefix}${d.name}/`)]),
        ].sort();
    }

    async getFileHandle(name: string, options?: {
        create?: boolean;
    }): Promise<FileSystemFileHandle> {
        if (this.dirs.has(name)) {
            throw new DOMException('a folder', 'TypeMismatchError');
        }
        if (!options?.create && !this.entries.has(name)) {
            throw new DOMException('missing', 'NotFoundError');
        }
        if (options?.create) {
            this.entries.add(name);
        }
        if (options?.create) {
            this.opensInZone.push(NgZone.isInAngularZone());
        }
        const chunks: Uint8Array[] = [];
        return {
            createWritable: async () => new WritableStream<Uint8Array>({
                write: chunk => { chunks.push(chunk); },
                close: () => {
                    this.written.set(name, new TextDecoder().decode(concat(chunks)));
                },
            }),
        } as unknown as FileSystemFileHandle;
    }

    async removeEntry(name: string): Promise<void> {
        this.entries.delete(name);
    }

    asHandle(): FileSystemDirectoryHandle {
        return this as unknown as FileSystemDirectoryHandle;
    }
}

function concat(chunks: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of chunks) {
        out.set(c, at);
        at += c.length;
    }
    return out;
}

const contents = (id: string) => `bytes of ${id}`;

describe('MultiFileDownloadService', () => {
    let connector: MockedObject<Connector>;
    let downloader: MockedObject<FileDownloaderService>;
    let picker: {
        available: boolean;
        pick: Mock;
    };
    /** Web's by default: no saving into Downloads by path. The extension's describe turns it on. */
    let downloadsFolder: {
        available: boolean;
        prepare: Mock;
        save: Mock;
    };
    let confirmation: MockedObject<ConfirmationService>;
    let messages: MockedObject<MessageService>;
    let overlay: ActionOverlayService;
    let appMessages: MockedObject<AppMessagesService>;
    let deletions: FolderDeletions;
    let zone: NgZone;
    let service: MultiFileDownloadService;
    let folder: FakeFolder;

    beforeEach(() => {
        connector = fakeConnector();
        connector.downloadStream.mockImplementation((_scope: ConnectionScope, id: string) => defer(() => of(new Response(contents(id)).body)));
        downloader = spyObj<FileDownloaderService>('FileDownloaderService', ['download']);
        folder = new FakeFolder('Reports');
        picker = { available: true, pick: vi.fn().mockImplementation(async () => folder.asHandle()) };
        downloadsFolder = {
            available: false,
            prepare: vi.fn().mockResolvedValue(true),
            save: vi.fn().mockResolvedValue(undefined),
        };
        confirmation = spyObj<ConfirmationService>('ConfirmationService', ['confirm']);
        messages = spyObj<MessageService>('MessageService', ['add']);
        overlay = new ActionOverlayService();
        appMessages = spyObj<AppMessagesService>('AppMessagesService', ['showError', 'showInfo']);
        zone = new NgZone({ enableLongStackTrace: false });
        deletions = new FolderDeletions();
        service = new MultiFileDownloadService(downloader, fakeRegistry(connector), picker as unknown as DirectoryPicker, downloadsFolder as unknown as DownloadsFolder, confirmation, messages, overlay, appMessages, spyObj<AnalyticsService>('AnalyticsService', ['trackFileDownload']), zone, deletions);
    });

    it('downloads nothing that a running folder delete covers, and says why', () => {
        const team = { ...file('team'), id: 'team/', isFolder: true };
        deletions.start(storageRef(SD), team);

        service.download(SD, [file('a.txt'), team]);

        expect(appMessages.showInfo).toHaveBeenCalledTimes(1);

        expect(appMessages.showInfo).toHaveBeenCalledWith('team is being deleted. Try again once it has finished.');
        expect(downloader.download).not.toHaveBeenCalled();
        expect(picker.pick).not.toHaveBeenCalled();
        deletions.end(storageRef(SD), team);
    });

    function asked(): Confirmation {
        expect(confirmation.confirm).toHaveBeenCalledTimes(1);
        return vi.mocked(confirmation.confirm).mock.lastCall[0];
    }

    /** Resolves once a toast with that severity has been added. */
    async function toast(severity: string): Promise<any> {
        for (let i = 0; i < 200; i++) {
            const found = vi.mocked(messages.add).mock.calls.map(a => a[0]).find(m => m.severity === severity);
            if (found) {
                return found;
            }
            await new Promise(r => setTimeout(r, 0));
        }
        throw new Error(`no ${severity} toast`);
    }

    it('downloads one file at once, with no question asked', () => {
        service.download(SD, [file('a.txt')]);

        expect(downloader.download).toHaveBeenCalledTimes(1);

        expect(downloader.download).toHaveBeenCalledWith({ storageDescriptor: SD, key: 'docs/a.txt', name: 'a.txt' });
        expect(confirmation.confirm).not.toHaveBeenCalled();
    });

    // Separate downloads would land every file of a folder loose in one place.
    it('says a folder needs a browser with a folder picker, and downloads nothing', () => {
        picker.available = false;
        service.download(SD, [folderItem]);

        expect(messages.add).toHaveBeenCalledTimes(1);

        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn',
            summary: 'Select at least one file to download.', detail: 'This browser cannot save a folder. Chrome and Edge can.' }));
        expect(downloader.download).not.toHaveBeenCalled();
        expect(connector.listItems).not.toHaveBeenCalled();
    });

    it('skips the folders without a picker, says so, and downloads the files', () => {
        picker.available = false;
        service.download(SD, [folderItem, file('a.txt')]);

        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'info', summary: '1 folder skipped' }));
        expect(downloader.download).toHaveBeenCalledTimes(1);
    });

    describe('a folder, where the browser can pick one', () => {
        const dir = (id: string, name: string): ExplorerItem => ({ id, parentId: '', name, displayPath: id, isFolder: true, extension: '' });
        const sized = (id: string, size: number): ExplorerItem => ({ ...file(id.split('/').pop()), id, size });
        const photos = dir('photos/', 'photos');
        const listings: Record<string, ExplorerItem[]> = {
            'photos/': [sized('photos/a.jpg', 1000), dir('photos/2024/', '2024'), dir('photos/empty/', 'empty')],
            'photos/2024/': [sized('photos/2024/b.jpg', 1000)],
            'photos/empty/': [],
        };

        beforeEach(() => { connector.listItems.mockImplementation((_scope: ConnectionScope, id: string) => of({ rows: listings[id] })); });

        it('counts everything in it, then asks only where it goes', async () => {
            service.download(SD, [photos]);
            await new Promise(r => setTimeout(r, 0));

            const ask = asked();
            expect(ask.header).toBe('Download “photos”');
            expect(ask.message).toBe('2 files and 2 subfolders, 2 kB.<br>Choose a folder to save them in. Subfolders are kept.'
                + '<br>Downloads itself cannot be chosen: pick or create a folder inside it.');
            expect(ask.acceptLabel).toBe('Choose folder…');
            expect(ask.rejectVisible, 'the close icon and Escape cancel').toBe(false);
        });

        it('saves it with its subfolders, the empty one too, inside the chosen folder', async () => {
            service.download(SD, [photos]);
            await new Promise(r => setTimeout(r, 0));
            asked().accept();

            expect((await toast('success')).summary).toBe('Saved “photos” (2 files) to “Reports”');
            await new Promise(r => setTimeout(r, 0));
            expect(folder.tree()).toEqual(['photos/', 'photos/2024/', 'photos/2024/b.jpg', 'photos/a.jpg', 'photos/empty/']);
            expect(folder.dirs.get('photos').dirs.get('2024').written.get('b.jpg')).toBe(contents('photos/2024/b.jpg'));
        });

        it('leaves a folder of the same name alone and numbers the new one', async () => {
            folder = new FakeFolder('Reports', [], ['photos']);
            service.download(SD, [photos]);
            await new Promise(r => setTimeout(r, 0));
            asked().accept();

            await toast('success');

            expect(folder.tree()).toContain('photos (1)/a.jpg');
            expect(folder.dirs.get('photos').tree(), 'the existing folder').toEqual([]);
        });

        it('puts the selected files beside the folder', async () => {
            service.download(SD, [photos, file('notes.txt')]);
            await new Promise(r => setTimeout(r, 0));
            const ask = asked();
            expect(ask.header).toBe('Download 2 items');
            ask.accept();

            await toast('success');

            expect(folder.tree()).toContain('notes.txt');
            expect(folder.tree()).toContain('photos/a.jpg');
        });

        it('names a file it could not save by its path in the folder', async () => {
            connector.downloadStream.mockImplementation((_scope: ConnectionScope, id: string) => id === 'photos/2024/b.jpg'
                ? throwError(() => new Error('403'))
                : of(new Response(contents(id)).body));
            service.download(SD, [photos]);
            await new Promise(r => setTimeout(r, 0));
            asked().accept();

            const failed = await toast('error');

            expect(failed.summary).toBe('Saved 1 of 2 files to “Reports”');
            expect(failed.detail).toContain('Not saved: photos/2024/b.jpg.');
        });

        it('makes a folder that holds no files, rather than refusing it', async () => {
            service.download(SD, [dir('photos/empty/', 'empty')]);
            await new Promise(r => setTimeout(r, 0));
            const ask = asked();
            expect(ask.message).toBe('No files, only folders.<br>Choose a folder to make them in.'
                + '<br>Downloads itself cannot be chosen: pick or create a folder inside it.');
            ask.accept();

            expect((await toast('success')).summary).toBe('Saved “empty” to “Reports”');
            await new Promise(r => setTimeout(r, 0));
            expect(folder.tree()).toEqual(['empty/']);
        });

        it('says so when the folder cannot be listed, and asks nothing', async () => {
            const refused = new Error('403');
            connector.listItems.mockReturnValue(throwError(() => refused));
            service.download(SD, [photos]);
            await new Promise(r => setTimeout(r, 0));

            expect(appMessages.showError).toHaveBeenCalledTimes(1);

            expect(appMessages.showError).toHaveBeenCalledWith(refused, '“photos” could not be listed');
            expect(confirmation.confirm).not.toHaveBeenCalled();
        });
    });

    describe('where the browser can pick a folder', () => {
        it('offers one folder for several files, or separate downloads', () => {
            service.download(SD, [file('a.txt'), file('b.txt'), file('c.txt')]);

            const ask = asked();
            expect(ask.header).toBe('Download 3 files');
            expect(ask.acceptLabel).toBe('Choose folder…');
            expect(ask.rejectLabel).toBe('Use download folder');
            expect(ask.message).not.toContain('allow');
            expect(ask.message, 'Chrome refuses Downloads itself in its picker').toContain('Downloads itself cannot be chosen: pick or create a folder inside it.');
            expect(overlay.count).toBe(1);
        });

        it('says what separate downloads cost once there are many', () => {
            const many = Array.from({ length: SEPARATE_DOWNLOADS_UNASKED + 1 }, (_, i) => file(`f${i}.txt`));
            service.download(SD, many);

            expect(asked().message).toContain(`allow ${many.length} downloads`);
        });

        it('saves every file into the chosen folder, outside the Angular zone, and says where', async () => {
            const files = [file('a.txt'), file('b.txt'), file('c.txt')];
            zone.run(() => service.download(SD, files));
            zone.run(() => asked().accept());

            const done = await toast('success');

            expect(picker.pick).toHaveBeenCalledTimes(1);
            expect([...folder.written.entries()].sort()).toEqual(files.map(f => [f.name, contents(f.id)] as [
                string,
                string
            ]));
            expect(folder.opensInZone, 'each write set up outside the zone').toEqual([false, false, false]);
            expect(done.summary).toBe('Saved 3 files to “Reports”');
            expect(downloader.download).not.toHaveBeenCalled();
            expect(overlay.count).toBe(0);
        });

        it('keeps a file already in the folder and numbers the new one, as a browser download would', async () => {
            folder = new FakeFolder('Reports', ['a.txt']);
            const twins = [file('a.txt'), { ...file('a.txt'), id: 'other/a.txt' }];
            service.download(SD, twins);
            asked().accept();

            await toast('success');

            expect([...folder.written.keys()].sort()).toEqual(['a (1).txt', 'a (2).txt']);
        });

        // On Windows and macOS the two are one file, and the second write would replace the first.
        it('never hands two names that differ only in case to one batch', async () => {
            service.download(SD, [file('report.txt'), { ...file('REPORT.txt'), id: 'docs/REPORT.txt' }]);
            asked().accept();

            await toast('success');

            expect([...folder.written.keys()].sort()).toEqual(['REPORT (1).txt', 'report.txt']);
        });

        it('saves a name the local system would refuse under a safe one', async () => {
            service.download(SD, [file('a/b.txt'), file('12:00:00.log')]);
            asked().accept();

            await toast('success');

            expect([...folder.written.keys()].sort()).toEqual(['12_00_00.log', 'a_b.txt']);
        });

        it('removes the entry of a file whose bytes stopped arriving', async () => {
            connector.downloadStream.mockImplementation((_scope: ConnectionScope, id: string) => of(id === 'docs/b.txt'
                ? new ReadableStream({ start: c => { c.enqueue(new Uint8Array([1, 2])); c.error(new Error('reset')); } })
                : new Response(contents(id)).body));
            service.download(SD, [file('a.txt'), file('b.txt')]);
            asked().accept();

            await toast('error');

            expect([...folder.entries].sort()).toEqual(['a.txt']);
        });

        it('saves the rest when one read fails, and names what was not saved', async () => {
            connector.downloadStream.mockImplementation((_scope: ConnectionScope, id: string) => id === 'docs/b.txt'
                ? throwError(() => new Error('403'))
                : of(new Response(contents(id)).body));
            service.download(SD, [file('a.txt'), file('b.txt'), file('c.txt')]);
            asked().accept();

            const failed = await toast('error');

            expect([...folder.written.keys()].sort()).toEqual(['a.txt', 'c.txt']);
            expect(failed.summary).toBe('Saved 2 of 3 files to “Reports”');
            expect(failed.detail).toContain('Not saved: b.txt.');
            expect(failed.detail).toContain('403');
            expect(failed.sticky).toBe(true);
        });

        it('does nothing when the folder dialog is closed', async () => {
            picker.pick.mockReturnValue(Promise.reject(new DOMException('closed', 'AbortError')));
            service.download(SD, [file('a.txt'), file('b.txt')]);
            asked().accept();
            await new Promise(r => setTimeout(r, 0));

            expect(messages.add).not.toHaveBeenCalled();
            expect(appMessages.showError).not.toHaveBeenCalled();
            expect(connector.downloadStream).not.toHaveBeenCalled();
            expect(downloader.download).not.toHaveBeenCalled();
        });

        it('says so when the folder cannot be opened', async () => {
            const refused = new DOMException('no gesture', 'SecurityError');
            picker.pick.mockReturnValue(Promise.reject(refused));
            service.download(SD, [file('a.txt'), file('b.txt')]);
            asked().accept();
            await new Promise(r => setTimeout(r, 0));

            expect(appMessages.showError).toHaveBeenCalledTimes(1);

            expect(appMessages.showError).toHaveBeenCalledWith(refused, 'The folder could not be opened');
            expect(connector.downloadStream).not.toHaveBeenCalled();
        });

        it('downloads each file for "Use download folder", and nothing for Escape', () => {
            service.download(SD, [file('a.txt'), file('b.txt')]);
            asked().reject(ConfirmEventType.CANCEL);
            expect(downloader.download).not.toHaveBeenCalled();
            expect(overlay.count).toBe(0);

            confirmation.confirm.mockClear();
            service.download(SD, [file('a.txt'), file('b.txt')]);
            asked().reject(ConfirmEventType.REJECT);
            expect(vi.mocked(downloader.download).mock.calls.map(a => a[0].key)).toEqual(['docs/a.txt', 'docs/b.txt']);
        });
    });

    describe('where the browser cannot pick a folder', () => {
        beforeEach(() => { picker.available = false; });

        it(`starts up to ${SEPARATE_DOWNLOADS_UNASKED} downloads without asking`, () => {
            const files = Array.from({ length: SEPARATE_DOWNLOADS_UNASKED }, (_, i) => file(`f${i}.txt`));
            service.download(SD, files);

            expect(confirmation.confirm).not.toHaveBeenCalled();
            expect(downloader.download).toHaveBeenCalledTimes(SEPARATE_DOWNLOADS_UNASKED);
        });

        it('warns before starting more, and starts them only on the go-ahead', () => {
            const files = Array.from({ length: SEPARATE_DOWNLOADS_UNASKED + 1 }, (_, i) => file(`f${i}.txt`));
            service.download(SD, files);

            const ask = asked();
            expect(ask.header).toBe(`Download ${files.length} files separately?`);
            expect(ask.acceptLabel).toBe(`Download ${files.length} files`);
            expect(downloader.download).not.toHaveBeenCalled();

            ask.reject(ConfirmEventType.REJECT);
            expect(downloader.download).not.toHaveBeenCalled();

            confirmation.confirm.mockClear();
            service.download(SD, files);
            asked().accept();
            expect(downloader.download).toHaveBeenCalledTimes(files.length);
        });
    });

    it('makes a name every system accepts', () => {
        expect(localName('report.txt')).toBe('report.txt');
        expect(localName('a\\b|c?.txt')).toBe('a_b_c_.txt');
        expect(localName('trailing. ')).toBe('trailing');
        expect(localName('..')).toBe('download');
    });

    // The extension: chrome.downloads writes by path, which Chrome's picker cannot do for Downloads.
    describe('where the app can save into Downloads by path', () => {
        const dir = (id: string, name: string): ExplorerItem => ({ id, parentId: '', name, displayPath: id, isFolder: true, extension: '' });
        const photos = dir('photos/', 'photos');

        beforeEach(() => {
            downloadsFolder.available = true;
            connector.mediaUrl.mockImplementation((_scope: ConnectionScope, id: string) => of({ presignedLink: `https://signed/${id}` }));
            connector.listItems.mockImplementation((_scope: ConnectionScope, id: string) => of({ rows: ({
                    'photos/': [file('a.jpg'), dir('photos/2024/', '2024')].map(r => r.isFolder ? r : { ...r, id: 'photos/a.jpg' }),
                    'photos/2024/': [{ ...file('b.jpg'), id: 'photos/2024/b.jpg' }],
                } as Record<string, ExplorerItem[]>)[id] ?? [] }));
        });

        it('offers Save to Downloads first, and the picker beside it', () => {
            service.download(SD, [file('a.txt'), file('b.txt')]);

            const ask = asked();
            expect(ask.acceptLabel).toBe('Save to Downloads');
            expect(ask.rejectLabel).toBe('Choose folder…');
            expect(ask.message).toBe('Save them in your Downloads folder, or choose another folder.');
        });

        it('saves each file under Downloads from its link, asking for the permission first', async () => {
            service.download(SD, [file('a.txt'), file('b.txt')]);
            asked().accept();

            expect((await toast('success')).summary).toBe('Saved 2 files to Downloads');
            expectCalledBefore(downloadsFolder.prepare, downloadsFolder.save);
            expect(vi.mocked(downloadsFolder.save).mock.calls).toEqual([['https://signed/docs/a.txt', 'a.txt'], ['https://signed/docs/b.txt', 'b.txt']]);
            expect(picker.pick).not.toHaveBeenCalled();
        });

        it('keeps a folder\'s subfolders in the paths it saves', async () => {
            service.download(SD, [photos]);
            await new Promise(r => setTimeout(r, 0));
            const ask = asked();
            expect(ask.message).toContain('Save it in your Downloads folder, subfolders kept, or choose another folder.');
            ask.accept();

            expect((await toast('success')).summary).toBe('Saved “photos” (2 files) to Downloads');
            expect(vi.mocked(downloadsFolder.save).mock.calls.map(a => a[1]).sort()).toEqual(['photos/2024/b.jpg', 'photos/a.jpg']);
        });

        // mediaUrl reads a device connection's whole file into the page; a signed link does not.
        it('hands Chrome a signed link where the connector has one, never the bytes', async () => {
            connector.streamingUrl.mockImplementation((_scope: ConnectionScope, id: string) => of(`https://s3/${id}?X-Amz-Signature=x`));
            service.download(SD, [file('a.txt'), file('b.txt')]);
            asked().accept();

            await toast('success');

            expect(vi.mocked(downloadsFolder.save).mock.calls.map(a => a[0]))
                .toEqual(['https://s3/docs/a.txt?X-Amz-Signature=x', 'https://s3/docs/b.txt?X-Amz-Signature=x']);
            expect(connector.mediaUrl).not.toHaveBeenCalled();
        });

        // The browser numbers file names only: two remote folders made one name would merge.
        it('keeps sibling folders apart that a safe or case-blind name would merge', async () => {
            connector.listItems.mockImplementation((_scope: ConnectionScope, id: string) => of({ rows: ({
                    'photos/': [dir('photos/a:b/', 'a:b'), dir('photos/a?b/', 'a?b'), dir('photos/Docs/', 'Docs'), dir('photos/docs/', 'docs')],
                    'photos/a:b/': [{ ...file('x.txt'), id: 'photos/a:b/x.txt' }],
                    'photos/a?b/': [{ ...file('x.txt'), id: 'photos/a?b/x.txt' }],
                    'photos/Docs/': [{ ...file('y.txt'), id: 'photos/Docs/y.txt' }],
                    'photos/docs/': [{ ...file('y.txt'), id: 'photos/docs/y.txt' }],
                } as Record<string, ExplorerItem[]>)[id] ?? [] }));
            service.download(SD, [photos]);
            await new Promise(r => setTimeout(r, 0));
            asked().accept();

            await toast('success');

            expect(vi.mocked(downloadsFolder.save).mock.calls.map(a => a[1]).sort()).toEqual(['photos/Docs/y.txt', 'photos/a_b (1)/x.txt', 'photos/a_b/x.txt', 'photos/docs (1)/y.txt']);
        });

        it('releases an in-memory link once its file is saved', async () => {
            connector.mediaUrl.mockReturnValue(of({ presignedLink: 'blob:held' }));
            const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
            service.download(SD, [file('a.txt'), file('b.txt')]);
            asked().accept();

            await toast('success');

            expect(revoke).toHaveBeenCalledWith('blob:held');
        });

        it('uses the picker when asked for another folder', async () => {
            service.download(SD, [file('a.txt'), file('b.txt')]);
            asked().reject(ConfirmEventType.REJECT);

            await toast('success');

            expect(picker.pick).toHaveBeenCalled();
            expect(downloadsFolder.save).not.toHaveBeenCalled();
        });

        it('saves nothing when the permission is refused, and says what to do', async () => {
            downloadsFolder.prepare.mockResolvedValue(false);
            service.download(SD, [file('a.txt'), file('b.txt')]);
            asked().accept();

            expect((await toast('warn')).detail).toBe('Allow it when Chrome asks, or choose a folder instead.');
            expect(downloadsFolder.save).not.toHaveBeenCalled();
        });

        it('names a file the browser could not save', async () => {
            downloadsFolder.save.mockImplementation(async (_url: string, path: string) => {
                if (path === 'b.txt') {
                    throw new Error('The download was interrupted (NETWORK_FAILED)');
                }
            });
            service.download(SD, [file('a.txt'), file('b.txt')]);
            asked().accept();

            const failed = await toast('error');
            expect(failed.summary).toBe('Saved 1 of 2 files to Downloads');
            expect(failed.detail).toContain('Not saved: b.txt.');
            expect(failed.detail).toContain('NETWORK_FAILED');
        });

        it('says empty folders are left out of Downloads, which only the picker keeps', async () => {
            connector.listItems.mockImplementation((_scope: ConnectionScope, id: string) => of({ rows: ({
                    'photos/': [{ ...file('a.jpg'), id: 'photos/a.jpg' }, dir('photos/empty/', 'empty')],
                } as Record<string, ExplorerItem[]>)[id] ?? [] }));
            service.download(SD, [photos]);
            await new Promise(r => setTimeout(r, 0));

            expect(asked().message).toContain('Empty folders are left out there (1); choosing a folder keeps them.');
        });

        it('says so when Chrome refuses to ask for the permission', async () => {
            const refused = new Error('This function must be called during a user gesture');
            downloadsFolder.prepare.mockRejectedValue(refused);
            service.download(SD, [file('a.txt'), file('b.txt')]);
            asked().accept();
            await new Promise(r => setTimeout(r, 0));

            expect(appMessages.showError).toHaveBeenCalledTimes(1);

            expect(appMessages.showError).toHaveBeenCalledWith(refused, 'Saving to Downloads could not start');
            expect(downloadsFolder.save).not.toHaveBeenCalled();
        });

        // A download makes no empty folder: only the picker can.
        it('sends a folder that holds no files to the picker', async () => {
            service.download(SD, [dir('photos/empty/', 'empty')]);
            await new Promise(r => setTimeout(r, 0));

            expect(asked().acceptLabel).toBe('Choose folder…');
        });
    });

    it('numbers a folder after its whole name, dots and all', () => {
        expect(numberedFolder('v1.2', 0)).toBe('v1.2');
        expect(numberedFolder('v1.2', 1)).toBe('v1.2 (1)');
    });

    it('numbers a name before its extension', () => {
        expect(numbered('a.txt', 0)).toBe('a.txt');
        expect(numbered('a.txt', 2)).toBe('a (2).txt');
        expect(numbered('README', 1)).toBe('README (1)');
        expect(numbered('.env', 1)).toBe('.env (1)');
    });

    // One bucket's CORS rule decides every file: the batch pauses on its first file.
    describe('paused by a read the browser refused', () => {
        const refused = new BrowserReadBlocked({ connectionId: 'c', rootId: 'b' }, 'docs/a.txt', 'https://signed');
        let pause: MockedObject<CorsPausePrompt>;

        beforeEach(() => {
            // Refused until the rule goes in, which the pause stands for.
            let allowed = false;
            connector.downloadStream.mockImplementation((_scope: ConnectionScope, id: string) => allowed ? defer(() => of(new Response(contents(id)).body)) : throwError(() => refused));
            pause = spyObj<CorsPausePrompt>('CorsPausePrompt', ['ask']);
            pause.ask.mockImplementation(async () => {
                allowed = true;
                return 'continue';
            });
            service = new MultiFileDownloadService(downloader, fakeRegistry(connector), picker as unknown as DirectoryPicker, downloadsFolder as unknown as DownloadsFolder, confirmation, messages, overlay, appMessages, spyObj<AnalyticsService>('AnalyticsService', ['trackFileDownload']), zone, deletions, pause);
        });

        /** Lets the batch run to its end; for the tests that wait on something not happening. */
        async function settled(): Promise<void> {
            for (let i = 0; i < 20; i++) {
                await new Promise(r => setTimeout(r, 0));
            }
        }

        it('asks once before saving anything, then continues into the same folder', async () => {
            service.download(SD, [file('a.txt'), file('b.txt'), file('c.txt')]);
            asked().accept();

            expect((await toast('success')).summary).toBe('Saved 3 files to “Reports”');
            expect(pause.ask).toHaveBeenCalledTimes(1);
            expect(pause.ask).toHaveBeenCalledWith({ failure: refused, doing: 'Saving 3 files to “Reports”' });
            expect([...folder.written.keys()].sort()).toEqual(['a.txt', 'b.txt', 'c.txt']);
        });

        it('saves nothing and says nothing more when cancelled', async () => {
            pause.ask.mockResolvedValue('cancel');
            service.download(SD, [file('a.txt'), file('b.txt')]);
            asked().accept();
            await settled();

            expect(pause.ask).toHaveBeenCalledTimes(1);
            expect(folder.written.size).toBe(0);
            expect(messages.add).not.toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
        });

        it('does not pause for a failure that is the file\'s own', async () => {
            connector.downloadStream.mockImplementation((_scope: ConnectionScope, id: string) => id === 'docs/a.txt'
                ? throwError(() => new Error('Access Denied'))
                : defer(() => of(new Response(contents(id)).body)));
            service.download(SD, [file('a.txt'), file('b.txt')]);
            asked().accept();
            await settled();

            expect(pause.ask).not.toHaveBeenCalled();
            expect([...folder.written.keys()]).toEqual(['b.txt']);
        });
    });
});
