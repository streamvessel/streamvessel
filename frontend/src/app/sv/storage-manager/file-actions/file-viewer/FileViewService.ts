import { Injectable } from '@angular/core';
import { ReplaySubject } from 'rxjs';
import { DialogService } from 'primeng/dynamicdialog';
import { ActionOverlayService } from '../action-overlay.service';
import { ViewPropertiesEvent } from '../object-properties/view-properties-event';
import { FileViewerShellComponent } from './file-viewer-shell/file-viewer-shell.component';
import { ViewerRequest } from './viewer-request';
import { openPropertiesDialog, viewerWindowConfig } from './viewer-dialogs';

@Injectable()
export class FileViewService {
    /** The open viewer window's request stream; null while none is open. */
    private requests: ReplaySubject<ViewerRequest> | null = null;

    constructor(public dialogService: DialogService, private overlay: ActionOverlayService) {
    }

    /**
     * Shows `request.items[request.index]` in the viewer window, opening it if none is open.
     * An open window takes the request and replaces its content: there is one window, never a
     * second one stacked on it (PrimeNG refuses a duplicate dialog without a word). Where a
     * file opens (a viewer, a state, a tab) is the window's call, whichever way it was reached.
     */
    open(request: ViewerRequest): void {
        if (!request.items[request.index]) { return; }
        if (this.requests) {
            this.requests.next(request);
            return;
        }
        const requests = new ReplaySubject<ViewerRequest>(1);
        requests.next(request);
        // Built per open, never a shared object that the next open mutates.
        const ref = this.dialogService.open(FileViewerShellComponent, {
            ...viewerWindowConfig({ requests }),
            // The shell takes the focus itself (its `ngAfterViewInit`).
            focusOnShow: false,
        });
        if (!ref) { return; }
        this.requests = requests;
        this.overlay.markOpen();
        ref.onClose.subscribe(() => {
            this.overlay.markClosed();
            requests.complete();
            if (this.requests === requests) { this.requests = null; }
        });
    }

    viewProperties(event: ViewPropertiesEvent): void {
        openPropertiesDialog(this.dialogService, this.overlay, event);
    }
}
