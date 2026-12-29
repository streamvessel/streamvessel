import { Injectable } from '@angular/core';
import { DialogService, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ConnectionActivityComponent, ConnectionActivityData } from './connection-activity.component';
import { SHEET_WINDOW_CLASS } from '../../common/sheet-window';

/** Holds the dialog within the window so its list scrolls inside it (styles.scss). */
export const ACTIVITY_DIALOG_CLASS = 'sv-activity-dialog';

/** Module-scoped, like the other dialog openers in SvModule.providers. */
@Injectable()
export class ConnectionActivityDialogService {

    constructor(private dialogService: DialogService) {
    }

    open(data: ConnectionActivityData): DynamicDialogRef | null {
        return this.dialogService.open(ConnectionActivityComponent, {
            header: `Activity: ${data.connectionName}`,
            modal: true,
            width: 'min(900px, 95vw)',
            styleClass: `${ACTIVITY_DIALOG_CLASS} ${SHEET_WINDOW_CLASS}`,
            baseZIndex: 10000,
            dismissableMask: true,
            // Its first focusable control is Load more, at the list's end: focusing it would scroll
            // past the newest entries and read the next page at once.
            focusOnShow: false,
            data,
        });
    }
}
