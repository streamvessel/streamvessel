import { inject, Injectable } from '@angular/core';
import { DialogService } from 'primeng/dynamicdialog';
import { Observable, take } from 'rxjs';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { EffectiveCapabilities } from '../../connectors/capabilities';
import { BucketVersioningStore, historyMayExist } from '../../service/bucket-versioning-store.service';
import { ActionOverlayService } from '../action-overlay.service';
import { VERSION_HISTORY_DIALOG } from '../dialog-components';
import { HIERARCHICAL_KEEPS_NO_HISTORY, historyOffered, historyRefusal } from './version-history-access';
import type { VersionHistoryData } from './version-history.component';

/** The class the dialog's size rules hang on. */
const VERSION_HISTORY_WINDOW_CLASS = 'sv-version-history-window';

/**
 * The Version history dialog, as the item menu and Properties offer it: whether a
 * file has one here, and the dialog itself. Restoring is `VersionRestoreService`'s.
 */
@Injectable()
export class VersionHistoryService {
    private readonly dialogService = inject(DialogService);
    private readonly overlay = inject(ActionOverlayService);
    private readonly store = inject(BucketVersioningStore);
    private readonly dialog = inject(VERSION_HISTORY_DIALOG);

    /**
     * Whether the item menu shows Version history on `item`: a file on a connector with history,
     * in a bucket that may keep it, where the caller holds history or a share could give it
     * (greyed then, with `refusal`), or on an Azure account that cannot keep any (greyed too). A bucket not asked about yet is asked now (see `waitingOn`).
     * A recipient whose share holds no history anywhere is not asked about the bucket: the entry
     * is greyed whatever it keeps.
     */
    offered(scope: ConnectionScope, item: ExplorerItem, caps: EffectiveCapabilities): boolean {
        if (item.isFolder || !caps.history) { return false; }
        if (!historyOffered(scope)) { return !!historyRefusal(scope, item); }
        return historyMayExist(this.store.peek(scope)) || this.neverKept(scope);
    }

    /** An Azure account that can keep no versions: said on the greyed entry rather than left out. */
    private neverKept(scope: ConnectionScope): boolean {
        return scope.connector === 'azure' && this.store.peek(scope) === 'NOT_SUPPORTED';
    }

    /** Why the entry is greyed on `item`, or '' where the caller may open it. */
    refusal(scope: ConnectionScope, item: ExplorerItem): string {
        return historyRefusal(scope, item) || (this.neverKept(scope) ? HIERARCHICAL_KEEPS_NO_HISTORY : '');
    }

    /**
     * Emits once the bucket's versioning is known, when `offered` could not say yet: a file where
     * history could be offered, in a bucket not asked about. Null otherwise.
     */
    waitingOn(scope: ConnectionScope, item: ExplorerItem): Observable<unknown> | null {
        if (item.isFolder || !historyOffered(scope) || this.store.peek(scope) !== undefined) { return null; }
        return this.store.status(scope).pipe(take(1));
    }

    open(scope: ConnectionScope, item: ExplorerItem): void {
        const ref = this.dialogService.open(this.dialog, {
            modal: true,
            showHeader: false,
            closeOnEscape: false,
            dismissableMask: false,
            width: '60rem',
            style: { maxWidth: 'calc(100vw - 1rem)' },
            contentStyle: { padding: '0', overflow: 'hidden' },
            styleClass: VERSION_HISTORY_WINDOW_CLASS,
            baseZIndex: 10000,
            position: 'center',
            data: { scope, item } satisfies VersionHistoryData,
        });
        if (!ref) { return; }
        this.overlay.markOpen();
        ref.onClose.subscribe(() => this.overlay.markClosed());
    }
}
