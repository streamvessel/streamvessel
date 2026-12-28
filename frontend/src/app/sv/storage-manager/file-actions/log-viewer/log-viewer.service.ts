import { Injectable } from '@angular/core';
import { DialogService } from 'primeng/dynamicdialog';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { ActionOverlayService } from '../action-overlay.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { LogViewerComponent, LogViewerData } from './log-viewer.component';
import { SHEET_WINDOW_CLASS } from '../../common/sheet-window';

/** Opens the log viewer over a log file or a folder of them. */
@Injectable()
export class LogViewerService {

    constructor(private dialogs: DialogService,
                private overlay: ActionOverlayService,
                private analytics: AnalyticsService) {
    }

    open(scope: ConnectionScope, item: ExplorerItem): void {
        const data: LogViewerData = { scope, item };
        const ref = this.dialogs.open(LogViewerComponent, {
            header: `Logs: ${item.displayPath || item.name}`,
            modal: true,
            // Sized by its classes (styles.scss): the whole screen on a phone.
            styleClass: `sv-log-window ${SHEET_WINDOW_CLASS}`,
            maximizable: true,
            resizable: true,
            draggable: true,
            baseZIndex: 10000,
            contentStyle: { overflow: 'hidden', height: '100%', display: 'flex', 'flex-direction': 'column' },
            data,
        });
        if (!ref) { return; }
        this.analytics.trackViewFile(item.isFolder ? 'log-viewer-folder' : 'log-viewer', scope.connector);
        this.overlay.markOpen();
        ref.onClose.subscribe(() => this.overlay.markClosed());
    }
}
