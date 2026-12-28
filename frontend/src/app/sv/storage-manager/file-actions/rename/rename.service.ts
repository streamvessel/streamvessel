import { Inject, Injectable, Type } from '@angular/core';
import { lastValueFrom, Observable, Subject, take } from 'rxjs';
import { ConnectionScope, sameStorage, StorageRef, storageRef } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { ExplorerChange } from '../../common/explorer-change';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { FileCopyMoveService } from '../file-copy-move/file-copy-move.service';
import { ExplorerClipboardService } from '../clipboard/explorer-clipboard.service';
import { ExplorerPanesService } from '../../service/explorer-panes.service';
import { S3StateService } from '../../service/s3-state.service';
import { BucketSearchService } from '../../search/bucket-search.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { NameTakenError } from '../../service/dto/name-taken';
import { nameFoldOf, sameName } from '../../common/name-fold';
import { renamedId, renamedItem } from './rename-name';
import { DialogService } from 'primeng/dynamicdialog';
import { ActionOverlayService } from '../action-overlay.service';
import { RENAME_DIALOG } from '../dialog-components';
import { UndoService } from '../undo/undo.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { FolderDeletions } from '../delete-object/folder-deletions.service';
import { PageFlush } from '../../common/page-flush';

export interface RenameRequest {
    storageDescriptor: ConnectionScope;
    item: ExplorerItem;
}

export interface RenameResult {
    storage: StorageRef;
    item: ExplorerItem;
    newId: string;
    /** False when an S3 folder moved only partly: its old prefix still holds objects. */
    complete: boolean;
}

@Injectable()
export class RenameService {

    private readonly resultSubject = new Subject<RenameResult>();
    readonly result$: Observable<RenameResult> = this.resultSubject.asObservable();

    private readonly changesSubject = new Subject<ExplorerChange>();
    readonly changes$: Observable<ExplorerChange> = this.changesSubject.asObservable();

    constructor(private storage: ConnectorRegistry,
                private copyMove: FileCopyMoveService,
                private clipboard: ExplorerClipboardService,
                private panes: ExplorerPanesService,
                private state: S3StateService,
                private bucketSearch: BucketSearchService,
                private analytics: AnalyticsService,
                private dialogService: DialogService,
                private overlay: ActionOverlayService,
                private undo: UndoService,
                private messages: AppMessagesService,
                private deletions: FolderDeletions,
                private page: PageFlush,
                @Inject(RENAME_DIALOG) private dialog: Type<unknown>) {
    }

    openDialog(request: RenameRequest): void {
        const ref = this.dialogService.open(this.dialog, {
            header: request.item.isFolder ? 'Rename folder' : 'Rename file',
            modal: true,
            closable: true,
            // The dialog handles Escape itself, so it can refuse while a rename is in flight.
            closeOnEscape: false,
            // The dialog places the caret itself; PrimeNG's own focus would undo the selection.
            focusOnShow: false,
            width: '28rem',
            breakpoints: { '640px': '90vw' },
            data: request,
        });
        // PrimeNG returns null instead of a second dialog of the same component.
        if (!ref) {
            return;
        }
        this.overlay.markOpen();
        ref.onClose.pipe(take(1)).subscribe(() => this.overlay.markClosed());
    }

    /** Whether the server renames in one step, rather than the app copying and deleting. */
    renamesInPlace(scope: ConnectionScope): boolean {
        return !!this.storage.for(scope).rename;
    }

    /** Settles when the dialog may close: after the server's MOVE, or once an S3 move has started. */
    async rename(scope: ConnectionScope, item: ExplorerItem, newName: string, offerUndo = true): Promise<void> {
        const refusal = this.deletions.refusalFor(storageRef(scope), [item.id])
            ?? this.deletions.refusalInto(storageRef(scope), renamedId(item, newName));
        if (refusal) {
            this.messages.showInfo(refusal);
            return;
        }
        // A delete still waiting out its Undo goes first: the new name may be the one it frees.
        await this.undo.flush();
        const connector = this.storage.for(scope);
        if (connector.rename) {
            await lastValueFrom(connector.rename(scope, item.id, newName));
            this.renamedOnServer(scope, item, newName, offerUndo);
            return;
        }
        if (await this.nameTaken(scope, item, newName)) {
            throw new NameTakenError(newName);
        }
        this.moveInPlace(scope, item, newName, offerUndo).catch(err => console.error('Rename failed', err));
    }

    /**
     * Whether another row of the folder holds `name`. Compared as the connector compares names, and
     * never against the item itself, so on a disk that ignores case `report.txt` to `Report.txt` is
     * no conflict, while `notes.txt` onto `report.txt` beside it still is.
     */
    private async nameTaken(scope: ConnectionScope, item: ExplorerItem, name: string): Promise<boolean> {
        const connector = this.storage.for(scope);
        const fold = nameFoldOf(connector.capabilities());
        const listing = await lastValueFrom(connector.listItems(scope, item.parentId));
        return listing.rows.some(row => row.id !== item.id && sameName(fold, row.name, name));
    }

    private async moveInPlace(scope: ConnectionScope, item: ExplorerItem, newName: string, offerUndo: boolean): Promise<void> {
        const batchId = crypto.randomUUID();
        const complete = await this.copyMove.copyMove({
            sourceStorageDescriptor: scope,
            destinationStorageDescriptor: scope,
            copyMoveItemsHandle: { sourceItem: item, action: 'move' },
            destinationPrefix: item.parentId,
            batchId,
            targetName: newName,
            rename: true,
        });
        try {
            this.storage.for(scope).releaseBatch(batchId);
        } finally {
            this.settle(scope, item, newName, complete, offerUndo);
        }
    }

    private renamedOnServer(scope: ConnectionScope, item: ExplorerItem, newName: string, offerUndo: boolean): void {
        // An upload or copy still waiting to be drawn could otherwise bring the old row back.
        this.page.now();
        const storage = storageRef(scope);
        this.bucketSearch.invalidate(scope.connectionId, scope.rootId);
        this.changesSubject.next({
            storage, parentId: item.parentId, entryIsFolder: item.isFolder,
            entry: { row: item, gone: true },
        });
        this.changesSubject.next({
            storage, parentId: item.parentId, entryIsFolder: item.isFolder,
            entry: { row: renamedItem(scope, item, newName) },
        });
        this.settle(scope, item, newName, true, offerUndo);
    }

    private settle(scope: ConnectionScope, item: ExplorerItem, newName: string, complete: boolean,
                   offerUndo: boolean): void {
        const newId = renamedId(item, newName);
        try {
            if (complete) {
                this.analytics.trackRename(item.isFolder, scope.connector);
                this.clipboard.forget(scope, item.id);
                if (item.isFolder) {
                    this.repointPanes(scope, item.id, newId);
                    this.state.repointFolder(scope, item.id, newId);
                }
            }
        } catch (err) {
            console.error('Rename clean-up failed', err);
        }
        this.resultSubject.next({ storage: storageRef(scope), item, newId, complete });
        if (complete && offerUndo) {
            // Undone the way it was done: a server rename back, or on S3 a move back in place.
            this.undo.offer({
                message: `Renamed to ${newName}`,
                undo: () => {
                    this.rename(scope, renamedItem(scope, item, newName), item.name, false)
                        .catch(err => this.messages.showError(err, 'Could not undo the rename'));
                },
            });
        }
    }

    private repointPanes(ref: StorageRef, from: string, to: string): void {
        for (const pane of this.panes.panes) {
            const prefix = pane.prefix;
            if (sameStorage(pane.storageDescriptor, ref) && prefix?.startsWith(from)) {
                this.panes.setPrefix(pane.id, to + prefix.slice(from.length));
            }
        }
    }
}
