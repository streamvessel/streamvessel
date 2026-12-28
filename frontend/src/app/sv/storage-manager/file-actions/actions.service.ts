import { inject, Injectable } from '@angular/core';
import type { ItemMenuClickEvent } from "../component/item-menu/item-menu-action.service";
import { containingPrefix, ExplorerItem } from "../common/explorer-item";
import type { ConnectionScope } from "../common/connection-scope";
import { FileViewService } from "./file-viewer/FileViewService";
import { viewableSiblings } from "./file-viewer/viewer-request";
import { FileCopyMoveService } from "./file-copy-move/file-copy-move.service";
import { DeleteObjectService } from "./delete-object/delete-object.service";
import { FileDownloaderService } from "./file-downloader/file-downloader.service";
import { MultiFileDownloadService } from "./file-downloader/multi-file-download.service";
import { ShareDialogService } from "../share/share-dialog.service";
import { FileCompareService } from "./compare/file-compare.service";
import { VersionHistoryChanges } from './version-history/version-history-changes.service';
import { FileUploadActionExecutorService } from "./file-upload/file-upload-action-executor.service";
import { CreateFolderActionExecutorService } from "../component/create-folder/create-folder-action-executor.service";
import { merge, Observable, Subject } from "rxjs";
import { ExplorerChange, FoldersLeft } from "../common/explorer-change";
import { AssistantChanges } from './assistant-changes.service';
import { TextEditorChanges } from "./text-editor/text-editor-changes.service";
import { SearchFolderEvent } from "../search/SearchFolderEvent";
import { UploadRequestEvent } from "./file-upload/UploadRequestEvent";
import { ExplorerClipboardService } from "./clipboard/explorer-clipboard.service";
import { ClipboardPasteExecutorService } from "./clipboard/clipboard-paste-executor.service";
import { RenameService } from "./rename/rename.service";
import { ConnectorRegistry } from "../connectors/connector-registry.service";
import { effectiveCapabilities } from '../connectors/capabilities';

/** Take the view into a folder, as create-folder's "Open it" does for a name already taken. */
export interface OpenFolderEvent {
    storageDescriptor: ConnectionScope;
    folderId: string;
}

@Injectable()
export class ActionsService {

    viewEdit: FileViewService;
    filesUpload: FileUploadActionExecutorService;
    copyMove: FileCopyMoveService;
    delete: DeleteObjectService;
    downloadFile: FileDownloaderService;
    /** Download for a selection, the one path the toolbar and the item menu share. */
    readonly downloadFiles = inject(MultiFileDownloadService);
    share: ShareDialogService;
    /** Comparing two files: the toolbar's offer for a selection, and the window it opens. */
    readonly compare = inject(FileCompareService);
    createFolder: CreateFolderActionExecutorService;
    clipboard: ExplorerClipboardService;
    paste: ClipboardPasteExecutorService;
    rename: RenameService;

    readonly changes$: Observable<ExplorerChange>;
    /** Each time the removals out of a storage end, naming the folders they left: see `FoldersLeft`. */
    readonly foldersLeft$: Observable<FoldersLeft>;

    private readonly connectors = inject(ConnectorRegistry);

    // Fire-and-forget: opens the search dialog scoped to a folder. No result stream.
    private readonly searchFolderSubject = new Subject<SearchFolderEvent>();
    readonly searchFolder$: Observable<SearchFolderEvent> = this.searchFolderSubject.asObservable();

    // Fire-and-forget: opens the upload dialog targeting a folder. No result
    // stream — completed uploads surface on filesUpload.result$ like any other.
    private readonly uploadRequestSubject = new Subject<UploadRequestEvent>();
    readonly uploadRequest$: Observable<UploadRequestEvent> = this.uploadRequestSubject.asObservable();

    // Fire-and-forget: the Explorer navigates into the folder, the tree-table reveals and expands it.
    private readonly openFolderSubject = new Subject<OpenFolderEvent>();
    readonly openFolder$: Observable<OpenFolderEvent> = this.openFolderSubject.asObservable();

    constructor(fileViewService: FileViewService,
                fileCopyMoveService: FileCopyMoveService,
                deleteObjectService: DeleteObjectService,
                fileDownloaderService: FileDownloaderService,
                shareDialogService: ShareDialogService,
                fileUploadService: FileUploadActionExecutorService,
                createFolderService: CreateFolderActionExecutorService,
                explorerClipboardService: ExplorerClipboardService,
                clipboardPasteExecutorService: ClipboardPasteExecutorService,
                renameService: RenameService) {
        this.viewEdit = fileViewService;
        this.copyMove = fileCopyMoveService;
        this.delete = deleteObjectService;
        this.downloadFile = fileDownloaderService;
        this.share = shareDialogService;
        this.filesUpload = fileUploadService;
        this.createFolder = createFolderService;
        this.clipboard = explorerClipboardService;
        this.paste = clipboardPasteExecutorService;
        this.rename = renameService;
        const assistantChanges = inject(AssistantChanges);
        this.changes$ = merge(
            fileUploadService.changes$, createFolderService.changes$,
            deleteObjectService.changes$, fileCopyMoveService.changes$, renameService.changes$,
            inject(TextEditorChanges).changes$, assistantChanges.changes$, inject(VersionHistoryChanges).changes$);
        this.foldersLeft$ = merge(fileCopyMoveService.foldersLeft$, deleteObjectService.foldersLeft$,
            assistantChanges.foldersLeft$);
    }

    openFolder(event: OpenFolderEvent): void {
        this.openFolderSubject.next(event);
    }

    /**
     * What a double-click or Enter on a file does: view it, or download it where the connector
     * withdraws viewing (a GitHub release asset), as the item menu would only offer Download.
     */
    open(storageDescriptor: ConnectionScope, item: ExplorerItem, siblings?: readonly ExplorerItem[]): void {
        const connector = this.connectors.for(storageDescriptor);
        const caps = effectiveCapabilities(connector.capabilities(), connector.itemCapabilities(item));
        if (caps.view) {
            this.view(storageDescriptor, item, siblings);
        } else if (caps.download) {
            this.downloadFile.download({ storageDescriptor, key: item.id, name: item.name, size: item.size });
        }
    }

    /**
     * Opens a file to read, as the menu's View does. `siblings` is the
     * listing the item was opened from, in the order on screen: Next and Previous walk its files.
     */
    view(storageDescriptor: ConnectionScope, item: ExplorerItem, siblings?: readonly ExplorerItem[], edit = false): void {
        const { items, index } = viewableSiblings(this.connectors.for(storageDescriptor), siblings, item);
        this.viewEdit.open({ storageDescriptor, items, index, edit });
    }

    handleItemMenuClick(event: ItemMenuClickEvent): void {
        const { storageDescriptor, item } = event;
        const key = item.id;
        switch (event.action) {
            case 'view':
                this.view(storageDescriptor, item, event.siblings);
                break;
            case 'edit':
                this.view(storageDescriptor, item, event.siblings, true);
                break;
            case 'delete':
                // DeleteObjectService absolutises its own items.
                this.delete.delete({ storageDescriptor, items: [item] });
                break;
            case 'properties':
                this.viewEdit.viewProperties({ storageDescriptor, key, permission: item.permission,
                    name: item.name, displayPath: item.displayPath });
                break;
            case 'download':
                this.downloadFile.download({ storageDescriptor, key, name: item.name, size: item.size });
                break;
            case 'share':
                this.share.open(storageDescriptor, [item]);
                break;
            case 'createFolder':
                // Defensive: the item menu only offers this on folders now, but a file
                // would still resolve correctly via containingPrefix's file leg.
                this.createFolder.openCreateFolderDialog({
                    storageDescriptor,
                    key: containingPrefix(item),
                });
                break;
            case 'searchFolder':
                this.searchFolderSubject.next({ storageDescriptor, prefix: item.id });
                break;
            case 'upload':
                this.uploadRequestSubject.next({ storageDescriptor, prefix: containingPrefix(item) });
                break;
            case 'copy':
                this.clipboard.set(storageDescriptor, [item], 'copy');
                break;
            case 'cut':
                this.clipboard.set(storageDescriptor, [item], 'move');
                break;
            case 'rename':
                this.rename.openDialog({ storageDescriptor, item });
                break;
            case 'paste':
                void this.paste.paste({ storageDescriptor, prefix: containingPrefix(item) });
                break;
        }
    }
}
