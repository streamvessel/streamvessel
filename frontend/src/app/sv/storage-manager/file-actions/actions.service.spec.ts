import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { ConnectorRegistry } from '../connectors/connector-registry.service';
import { fakeConnector } from '../connectors/testing/fake-connector';
import { fakeRegistry } from '../connectors/testing/fake-registry';
import { ActionsService } from './actions.service';
import { FileCompareService } from './compare/file-compare.service';
import { FileViewService } from './file-viewer/FileViewService';
import { FileCopyMoveService } from './file-copy-move/file-copy-move.service';
import { DeleteObjectService } from './delete-object/delete-object.service';
import { FileDownloaderService } from './file-downloader/file-downloader.service';
import { MultiFileDownloadService } from './file-downloader/multi-file-download.service';
import { ShareDialogService } from '../share/share-dialog.service';
import { FileUploadActionExecutorService } from './file-upload/file-upload-action-executor.service';
import { CreateFolderActionExecutorService } from '../component/create-folder/create-folder-action-executor.service';
import { ExplorerClipboardService } from './clipboard/explorer-clipboard.service';
import { ClipboardPasteExecutorService } from './clipboard/clipboard-paste-executor.service';
import { containingPrefix } from '../common/explorer-item';
import { NEVER, Subject } from 'rxjs';
import { ExplorerChange, FoldersLeft } from '../common/explorer-change';
import { RenameService } from './rename/rename.service';
import { spyObj } from '../../../../testing/spy-obj';

describe('ActionsService.handleItemMenuClick mapping', () => {
    let service: ActionsService;
    let viewEdit: MockedObject<FileViewService>;
    let del: MockedObject<DeleteObjectService>;
    let download: MockedObject<FileDownloaderService>;
    let share: MockedObject<ShareDialogService>;
    let createFolder: MockedObject<CreateFolderActionExecutorService>;
    let clipboard: MockedObject<ExplorerClipboardService>;
    let paste: MockedObject<ClipboardPasteExecutorService>;
    let rename: MockedObject<RenameService>;
    let connector: ReturnType<typeof fakeConnector>;

    const sd = { connectionId: 'c', rootId: 'b' };
    const fileItem: any = { id: 'a/x.txt', parentId: 'a/', displayPath: 'a/x.txt',
        name: 'x.txt', isFolder: false, extension: 'txt', permission: 'FULL' };
    const folderItem: any = { id: 'dir/', parentId: '', displayPath: 'dir/',
        name: 'dir', isFolder: true, extension: '', permission: 'FULL' };

    beforeEach(() => {
        connector = fakeConnector();
        viewEdit = spyObj<FileViewService>('FileViewService', ['viewProperties', 'open']);
        del = spyObj<DeleteObjectService>('DeleteObjectService', ['delete'], { changes$: NEVER, foldersLeft$: NEVER });
        download = spyObj<FileDownloaderService>('FileDownloaderService', ['download']);
        share = spyObj<ShareDialogService>('ShareDialogService', ['open']);
        createFolder = spyObj<CreateFolderActionExecutorService>('CreateFolderActionExecutorService', ['openCreateFolderDialog'], { changes$: NEVER });
        clipboard = spyObj<ExplorerClipboardService>('ExplorerClipboardService', ['set', 'clear']);
        paste = spyObj<ClipboardPasteExecutorService>('ClipboardPasteExecutorService', ['paste']);
        rename = spyObj<RenameService>('RenameService', ['rename', 'openDialog'], { changes$: NEVER });

        TestBed.configureTestingModule({
            providers: [
                ActionsService,
                { provide: FileCompareService, useValue: {} },
                { provide: FileViewService, useValue: viewEdit },
                {
                    provide: FileCopyMoveService,
                    useValue: spyObj<FileCopyMoveService>('FileCopyMoveService', ['copyMove'], { changes$: NEVER, foldersLeft$: NEVER }),
                },
                { provide: DeleteObjectService, useValue: del },
                { provide: FileDownloaderService, useValue: download },
                { provide: MultiFileDownloadService, useValue: spyObj<MultiFileDownloadService>('MultiFileDownloadService', ['download']) },
                { provide: ShareDialogService, useValue: share },
                {
                    provide: FileUploadActionExecutorService,
                    useValue: spyObj<FileUploadActionExecutorService>('FileUploadActionExecutorService', ['upload'], { changes$: NEVER }),
                },
                { provide: CreateFolderActionExecutorService, useValue: createFolder },
                { provide: ExplorerClipboardService, useValue: clipboard },
                { provide: ClipboardPasteExecutorService, useValue: paste },
                { provide: RenameService, useValue: rename },
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
            ],
        });
        service = TestBed.inject(ActionsService);
    });

    describe('open (double-click, Enter)', () => {
        it('views a file the connector lets it view, with the listing it came from', () => {
            const siblings = [fileItem];
            service.open(sd, fileItem, siblings);
            expect(viewEdit.open).toHaveBeenCalledWith(expect.objectContaining({ storageDescriptor: sd, index: 0 }));
            expect(download.download).not.toHaveBeenCalled();
        });

        // A GitHub release asset: no viewer, an empty editor and a toast before this.
        it('downloads a file whose viewing is withdrawn', () => {
            connector.itemCapabilities.mockReturnValue({ view: false });
            service.open(sd, { ...fileItem, size: 7 });
            expect(viewEdit.open).not.toHaveBeenCalled();
            expect(download.download).toHaveBeenCalledWith({ storageDescriptor: sd, key: 'a/x.txt', name: 'x.txt', size: 7 });
        });

        it('does nothing where neither is allowed', () => {
            connector.itemCapabilities.mockReturnValue({ view: false, download: false });
            service.open(sd, fileItem);
            expect(viewEdit.open).not.toHaveBeenCalled();
            expect(download.download).not.toHaveBeenCalled();
        });
    });

    describe('view', () => {
        const other: any = { ...fileItem, id: 'a/y.txt', name: 'y.txt', displayPath: 'a/y.txt' };
        const sub: any = { ...folderItem, id: 'a/sub/', parentId: 'a/' };

        it('opens the item alone when the caller has no listing', () => {
            service.handleItemMenuClick({ action: 'view', storageDescriptor: sd, item: fileItem });

            expect(viewEdit.open).toHaveBeenCalledTimes(1);

            expect(viewEdit.open).toHaveBeenCalledWith({ storageDescriptor: sd, items: [fileItem], index: 0, edit: false });
        });

        // Next and Previous walk the files on screen: folders are places to go, not files to view.
        it('hands the viewer the listing\'s files, positioned at the item', () => {
            service.view(sd, other, [fileItem, sub, other]);

            expect(viewEdit.open).toHaveBeenCalledTimes(1);

            expect(viewEdit.open).toHaveBeenCalledWith({ storageDescriptor: sd, items: [fileItem, other], index: 1, edit: false });
        });

        it('leaves out an archive that opens as a folder', () => {
            const zip: any = { ...fileItem, id: 'a/b.zip', name: 'b.zip', extension: 'zip' };
            connector.openAsFolder.mockImplementation((row: any) => row.id === zip.id ? 'a/b.zip!/' : undefined);

            service.view(sd, other, [zip, fileItem, other]);

            expect(viewEdit.open).toHaveBeenCalledTimes(1);

            expect(viewEdit.open).toHaveBeenCalledWith(expect.objectContaining({
                items: [fileItem, other], index: 1
            }));
        });

        it('passes the menu\'s listing through', () => {
            service.handleItemMenuClick({ action: 'view', storageDescriptor: sd, item: other, siblings: [fileItem, other] });

            expect(viewEdit.open).toHaveBeenCalledTimes(1);

            expect(viewEdit.open).toHaveBeenCalledWith(expect.objectContaining({ index: 1 }));
        });
    });

    it('share on a folder -> the Share dialog for that folder', () => {
        service.handleItemMenuClick({ action: 'share', storageDescriptor: sd, item: folderItem });
        expect(share.open).toHaveBeenCalledWith(sd, [folderItem]);
    });

    it('edit -> viewEdit.open with edit=true', () => {
        service.handleItemMenuClick({ action: 'edit', storageDescriptor: sd, item: fileItem });
        expect(viewEdit.open).toHaveBeenCalledWith({
            storageDescriptor: sd, items: [fileItem], index: 0, edit: true,
        });
    });

    it('delete -> delete.delete with the item wrapped in an array', () => {
        service.handleItemMenuClick({ action: 'delete', storageDescriptor: sd, item: fileItem });
        expect(del.delete).toHaveBeenCalledWith({ storageDescriptor: sd, items: [fileItem] });
    });

    it('properties (file) -> viewEdit.viewProperties with the object key', () => {
        service.handleItemMenuClick({ action: 'properties', storageDescriptor: sd, item: fileItem });
        expect(viewEdit.viewProperties).toHaveBeenCalledWith({
            storageDescriptor: sd, key: 'a/x.txt', permission: 'FULL', name: 'x.txt', displayPath: 'a/x.txt',
        });
    });

    it('download -> downloadFile.download with key, name and size', () => {
        service.handleItemMenuClick({ action: 'download', storageDescriptor: sd, item: { ...fileItem, size: 7 } });
        expect(download.download).toHaveBeenCalledWith({
            storageDescriptor: sd, key: 'a/x.txt', name: 'x.txt', size: 7,
        });
    });

    it('share -> the Share dialog for the item', () => {
        service.handleItemMenuClick({ action: 'share', storageDescriptor: sd, item: fileItem });
        expect(share.open).toHaveBeenCalledWith(sd, [fileItem]);
    });

    it('createFolder (folder node) -> createFolder.openCreateFolderDialog with the folder prefix', () => {
        service.handleItemMenuClick({ action: 'createFolder', storageDescriptor: sd, item: folderItem });
        expect(createFolder.openCreateFolderDialog).toHaveBeenCalledWith({
            storageDescriptor: sd, key: 'dir/',
        });
    });

    it('properties (folder) -> viewEdit.viewProperties with the folder prefix', () => {
        service.handleItemMenuClick({ action: 'properties', storageDescriptor: sd, item: folderItem });
        expect(viewEdit.viewProperties).toHaveBeenCalledWith(expect.objectContaining({
            storageDescriptor: sd, key: 'dir/',
        }));
    });

    // The unscoped cases above pass whether or not the action layer converts, so a
    // scoped scope is the only thing that pins this. The fixtures must be scoped
    // too: an unscoped item's id and key are the same string.
    describe('scoped connection', () => {
        const scoped = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' };
        const scopedFile: any = {
            id: 'team/docs/a/x.txt', parentId: 'team/docs/a/',
            displayPath: 'a/x.txt', name: 'x.txt', isFolder: false, extension: 'txt',
        };
        const scopedFolder: any = {
            id: 'team/docs/dir/', parentId: 'team/docs/',
            displayPath: 'dir/', name: 'dir', isFolder: true, extension: '',
        };

        it('properties -> absolute key', () => {
            service.handleItemMenuClick({ action: 'properties', storageDescriptor: scoped, item: scopedFile });
            expect(viewEdit.viewProperties).toHaveBeenCalledWith(expect.objectContaining({ key: 'team/docs/a/x.txt' }));
        });

        it('properties on a folder -> absolute prefix', () => {
            service.handleItemMenuClick({ action: 'properties', storageDescriptor: scoped, item: scopedFolder });
            expect(viewEdit.viewProperties).toHaveBeenCalledWith(expect.objectContaining({ key: 'team/docs/dir/' }));
        });

        it('download -> absolute key', () => {
            service.handleItemMenuClick({ action: 'download', storageDescriptor: scoped, item: scopedFile });
            expect(download.download).toHaveBeenCalledWith(expect.objectContaining({ key: 'team/docs/a/x.txt', name: 'x.txt' }));
        });

        it('share -> the item whole, its id already absolute', () => {
            service.handleItemMenuClick({ action: 'share', storageDescriptor: scoped, item: scopedFile });
            expect(share.open).toHaveBeenCalledWith(scoped, [expect.objectContaining({ id: 'team/docs/a/x.txt' })]);
        });

        it('delete -> items are passed through whole (DeleteObjectService reads ids)', () => {
            service.handleItemMenuClick({ action: 'delete', storageDescriptor: scoped, item: scopedFile });
            expect(del.delete).toHaveBeenCalledWith({ storageDescriptor: scoped, items: [scopedFile] });
        });

        it('createFolder targets the folder id, absolutised exactly once', () => {
            service.handleItemMenuClick({ action: 'createFolder', storageDescriptor: scoped, item: scopedFolder });
            expect(createFolder.openCreateFolderDialog).toHaveBeenCalledWith({
                storageDescriptor: scoped, key: 'team/docs/dir/',
            });
        });

        it('createFolder on a file targets its parent id, absolutised exactly once', () => {
            service.handleItemMenuClick({ action: 'createFolder', storageDescriptor: scoped, item: scopedFile });
            expect(createFolder.openCreateFolderDialog).toHaveBeenCalledWith({
                storageDescriptor: scoped, key: 'team/docs/a/',
            });
        });

        it('searchFolder emits an absolute prefix', () => {
            const events: any[] = [];
            service.searchFolder$.subscribe(e => events.push(e));
            service.handleItemMenuClick({ action: 'searchFolder', storageDescriptor: scoped, item: scopedFolder });
            expect(events[0].prefix).toBe('team/docs/dir/');
        });

        it('upload emits an absolute prefix', () => {
            const events: any[] = [];
            service.uploadRequest$.subscribe(e => events.push(e));
            service.handleItemMenuClick({ action: 'upload', storageDescriptor: scoped, item: scopedFolder });
            expect(events[0].prefix).toBe('team/docs/dir/');
        });

        it('paste emits an absolute prefix', () => {
            service.handleItemMenuClick({ action: 'paste', storageDescriptor: scoped, item: scopedFolder });
            expect(paste.paste).toHaveBeenCalledWith({
                storageDescriptor: scoped, prefix: 'team/docs/dir/',
            });
        });
    });

    it('searchFolder -> emits the folder prefix on searchFolder$', () => {
        const events: any[] = [];
        service.searchFolder$.subscribe(e => events.push(e));
        service.handleItemMenuClick({ action: 'searchFolder', storageDescriptor: sd, item: folderItem });
        expect(events).toEqual([{ storageDescriptor: sd, prefix: 'dir/' }]);
    });

    it('upload -> emits the folder prefix on uploadRequest$', () => {
        const events: any[] = [];
        service.uploadRequest$.subscribe(e => events.push(e));
        service.handleItemMenuClick({ action: 'upload', storageDescriptor: sd, item: folderItem });
        expect(events).toEqual([{ storageDescriptor: sd, prefix: 'dir/' }]);
    });

    // Upload and Create folder target the folder an item LIVES IN, so invoking
    // either from a file's menu acts on that file's folder — preserving what
    // createObjectKeyPrefix did for file nodes.
    it('upload -> emits the containing folder for a file item', () => {
        const events: any[] = [];
        service.uploadRequest$.subscribe(e => events.push(e));
        service.handleItemMenuClick({ action: 'upload', storageDescriptor: sd, item: fileItem });
        expect(events).toEqual([{ storageDescriptor: sd, prefix: 'a/' }]);
    });

    it('createFolder (file item) -> openCreateFolderDialog with the containing folder', () => {
        service.handleItemMenuClick({ action: 'createFolder', storageDescriptor: sd, item: fileItem });
        expect(createFolder.openCreateFolderDialog).toHaveBeenCalledWith({
            storageDescriptor: sd, key: 'a/',
        });
    });

    it('createFolder (top-level file item) -> targets the bucket root, not "/"', () => {
        service.handleItemMenuClick({
            action: 'createFolder', storageDescriptor: sd,
            item: { id: 'top.txt', parentId: '', displayPath: 'top.txt',
                name: 'top.txt', isFolder: false, extension: 'txt' } as any,
        });
        expect(createFolder.openCreateFolderDialog).toHaveBeenCalledWith({
            storageDescriptor: sd, key: '',
        });
    });

    it('copy puts the clicked item on the clipboard, scope-relative', () => {
        service.handleItemMenuClick({ action: 'copy', storageDescriptor: sd, item: fileItem });

        expect(clipboard.set).toHaveBeenCalledWith(sd, [fileItem], 'copy');
    });

    it('cut puts it on as a move', () => {
        service.handleItemMenuClick({ action: 'cut', storageDescriptor: sd, item: fileItem });

        expect(clipboard.set).toHaveBeenCalledWith(sd, [fileItem], 'move');
    });

    it('rename -> the rename dialog for the clicked item', () => {
        service.handleItemMenuClick({ action: 'rename', storageDescriptor: sd, item: fileItem });

        expect(rename.openDialog).toHaveBeenCalledWith({ storageDescriptor: sd, item: fileItem });
    });

    it('paste targets the clicked folder', () => {
        service.handleItemMenuClick({ action: 'paste', storageDescriptor: sd, item: folderItem });

        expect(paste.paste).toHaveBeenCalledWith({
            storageDescriptor: sd, prefix: containingPrefix(folderItem),
        });
    });
});

// The views refresh off this one stream. A dropped merge arm silently makes that
// action's view stale, and every other spec here stubs changes$ as NEVER.
describe('ActionsService.changes$', () => {

    it('relays a change from each mutating service, and the folders left from the two that remove', () => {
        const left = { delete: new Subject<FoldersLeft>(), copyMove: new Subject<FoldersLeft>() };
        const sources = {
            upload: new Subject<ExplorerChange>(),
            createFolder: new Subject<ExplorerChange>(),
            delete: new Subject<ExplorerChange>(),
            copyMove: new Subject<ExplorerChange>(),
            rename: new Subject<ExplorerChange>(),
        };
        TestBed.configureTestingModule({
            providers: [
                ActionsService,
                { provide: FileCompareService, useValue: {} },
                { provide: FileViewService, useValue: spyObj<FileViewService>('FileViewService', ['viewProperties']) },
                {
                    provide: FileCopyMoveService,
                    useValue: spyObj<FileCopyMoveService>('FileCopyMoveService', ['copyMove'], { changes$: sources.copyMove, foldersLeft$: left.copyMove }),
                },
                {
                    provide: DeleteObjectService,
                    useValue: spyObj<DeleteObjectService>('DeleteObjectService', ['delete'], { changes$: sources.delete, foldersLeft$: left.delete }),
                },
                { provide: FileDownloaderService, useValue: spyObj<FileDownloaderService>('FileDownloaderService', ['download']) },
                { provide: MultiFileDownloadService, useValue: spyObj<MultiFileDownloadService>('MultiFileDownloadService', ['download']) },
                { provide: ShareDialogService, useValue: spyObj<ShareDialogService>('ShareDialogService', ['open']) },
                {
                    provide: FileUploadActionExecutorService,
                    useValue: spyObj<FileUploadActionExecutorService>('FileUploadActionExecutorService', ['upload'], { changes$: sources.upload }),
                },
                {
                    provide: CreateFolderActionExecutorService,
                    useValue: spyObj<CreateFolderActionExecutorService>('CreateFolderActionExecutorService', ['openCreateFolderDialog'], { changes$: sources.createFolder }),
                },
                { provide: ExplorerClipboardService, useValue: spyObj<ExplorerClipboardService>('ExplorerClipboardService', ['set', 'clear']) },
                { provide: ClipboardPasteExecutorService, useValue: spyObj<ClipboardPasteExecutorService>('ClipboardPasteExecutorService', ['paste']) },
                {
                    provide: RenameService,
                    useValue: spyObj<RenameService>('RenameService', ['rename'], { changes$: sources.rename }),
                },
            ],
        });

        const seen: string[] = [];
        TestBed.inject(ActionsService).changes$.subscribe(c => seen.push(c.parentId));
        for (const [name, source] of Object.entries(sources)) {
            source.next({ storage: { connectionId: 'c', rootId: 'b' }, parentId: name, entryIsFolder: false });
        }

        expect(seen).toEqual(['upload', 'createFolder', 'delete', 'copyMove', 'rename']);

        const ended: string[] = [];
        TestBed.inject(ActionsService).foldersLeft$.subscribe(event => ended.push(...event.folderIds));
        for (const [name, source] of Object.entries(left)) {
            source.next({ storage: { connectionId: 'c', rootId: 'b' }, folderIds: [name] });
        }

        expect(ended).toEqual(['delete', 'copyMove']);
    });
});
