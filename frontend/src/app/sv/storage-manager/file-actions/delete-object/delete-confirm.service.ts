import { Injectable } from '@angular/core';
import { DialogService } from 'primeng/dynamicdialog';
import { map, Observable, of, take, tap } from 'rxjs';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { LayoutService } from '../../../../layout/service/app.layout.service';
import { ActionOverlayService } from '../action-overlay.service';
import { DeleteConfirmDialogComponent } from './delete-confirm-dialog.component';
import { FolderDeleteDialogComponent, FolderDeleteFollow } from './folder-delete-dialog.component';

export interface DeleteQuestion {
    storageDescriptor: ConnectionScope;
    items: readonly ExplorerItem[];
    /** Where a delete moves things to, "the Zoom trash", when it is not a delete for good. */
    trashName?: string | null;
    /** That Show deleted can bring them back (`restorableNote`), where it can; the delete is then not for good. */
    restorable?: string | null;
}

/**
 * The one delete confirmation, for a folder and a selection; a single file goes without one,
 * behind its five-second Undo. It names what goes, counts what a folder holds, says whether Undo
 * follows, and puts the focus on Cancel. A folder delete then runs under a dialog of its own.
 */
@Injectable()
export class DeleteConfirmService {

    constructor(private dialogService: DialogService,
                private overlay: ActionOverlayService,
                private layout: LayoutService) {
    }

    /** Emits once: true to delete. */
    ask(question: DeleteQuestion): Observable<boolean> {
        const count = question.items.length;
        const ref = this.dialogService.open(DeleteConfirmDialogComponent, {
            header: question.trashName
                ? `Move ${count === 1 ? `this ${question.items[0].isFolder ? 'folder' : 'file'}` : `${count} items`} to ${question.trashName}?`
                : count === 1
                    ? `Delete ${question.items[0].isFolder ? 'folder' : 'file'}?`
                    : `Delete ${count} items?`,
            modal: true,
            closable: true,
            closeOnEscape: true,
            // The dialog focuses Cancel itself; PrimeNG would focus the first control.
            focusOnShow: false,
            width: '30rem',
            breakpoints: { '640px': '95vw' },
            position: this.layout.isMobile() ? 'bottom' : 'center',
            data: question,
        });
        if (!ref) {
            return of(false);
        }
        this.overlay.markOpen();
        // Closed once per dialog, however many subscribe to the answer.
        ref.onClose.pipe(take(1)).subscribe(() => this.overlay.markClosed());
        return ref.onClose.pipe(take(1), map(answer => answer === true));
    }

    /** Blocks the app while a folder delete runs; emits once, true when sent to the background. */
    follow(data: FolderDeleteFollow): Observable<boolean> {
        const ref = this.dialogService.open(FolderDeleteDialogComponent, {
            showHeader: false,
            modal: true,
            closable: false,
            closeOnEscape: false,
            width: '28rem',
            breakpoints: { '640px': '95vw' },
            position: this.layout.isMobile() ? 'bottom' : 'center',
            data,
        });
        if (!ref) {
            return of(true);
        }
        this.overlay.markOpen();
        return ref.onClose.pipe(take(1), tap(() => this.overlay.markClosed()), map(backgrounded => backgrounded === true));
    }
}
