import { inject, Injectable } from '@angular/core';
import { DialogService, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ActionOverlayService } from '../file-actions/action-overlay.service';
import { ConnectionScope, storageRef } from '../common/connection-scope';
import { FolderDeletions } from '../file-actions/delete-object/folder-deletions.service';
import { AppMessagesService } from '../../../service/app-messages.service';
import { ExplorerItem } from '../common/explorer-item';
import { ShareConnection, ShareDialogComponent, ShareDialogData, shareDialogTitle } from './share-dialog.component';
import { ShareMethod } from './share-options';

export interface ShareDialogOptions {
    /** The way to open on: "Use with AI apps…" names 'ai'. */
    method?: ShareMethod;
}

/** Opens the Share dialog: the one way in for the item menu, the toolbar, the viewer and Connections. */
@Injectable()
export class ShareDialogService {

    private readonly deletions = inject(FolderDeletions);
    private readonly messages = inject(AppMessagesService);

    constructor(private dialogService: DialogService, private overlay: ActionOverlayService) {
    }

    open(storageDescriptor: ConnectionScope, items: readonly ExplorerItem[], options: ShareDialogOptions = {}): void {
        if (items.length === 0) { return; }
        const refusal = this.deletions.refusalFor(storageRef(storageDescriptor), items.map(item => item.id));
        if (refusal) {
            this.messages.showInfo(refusal);
            return;
        }
        this.show({ storageDescriptor, items, ...(options.method ? { method: options.method } : {}) });
    }

    /**
     * A connection from the Connections page, on the account, owned or shared with you: the dialog
     * asks Where (the whole connection or one bucket) and offers Invite people and AI apps, or AI
     * apps alone on one shared with you.
     */
    openForConnection(connection: ShareConnection): DynamicDialogRef | null {
        const fixed = connection.bucketPath?.split('/')[0] ?? '';
        return this.show({
            storageDescriptor: {
                connectionId: connection.connectionId, rootId: fixed, accountConnection: true,
                canManageAccess: connection.owned,
                ...(connection.connector ? { connector: connection.connector } : {}),
            },
            items: [], connection,
            ...(connection.owned ? {} : { method: 'ai' as const }),
        });
    }

    private show(data: ShareDialogData): DynamicDialogRef | null {
        const ref = this.dialogService.open(ShareDialogComponent, {
            header: shareDialogTitle(data),
            modal: true,
            width: 'min(42rem, 95vw)',
            styleClass: 'sv-share-dialog',
            dismissableMask: true,
            baseZIndex: 10000,
            data,
        });
        if (!ref) { return null; }
        this.overlay.markOpen();
        ref.onClose.subscribe(() => this.overlay.markClosed());
        return ref;
    }
}
