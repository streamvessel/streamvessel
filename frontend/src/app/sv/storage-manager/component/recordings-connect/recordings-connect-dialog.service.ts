import { Injectable } from '@angular/core';
import { DialogService, DynamicDialogRef } from 'primeng/dynamicdialog';
import { RecordingsConnectComponent, RecordingsConnectData } from './recordings-connect.component';
import { recordingsProvider } from '../recordings-provider';

/** Module-scoped, like the other dialog openers in SvModule.providers. */
@Injectable()
export class RecordingsConnectDialogService {

    constructor(private dialogService: DialogService) {
    }

    /**
     * Closes with a `RecordingsConnectResult` once a connection is saved, with nothing when cancelled.
     * `data.connector` picks the provider (Zoom when absent); a `connectionId` signs one in again.
     */
    open(data: RecordingsConnectData = {}): DynamicDialogRef {
        const label = recordingsProvider(data.connector).label;
        return this.dialogService.open(RecordingsConnectComponent, {
            header: data.connectionId ? `Sign in to ${label} again` : `Connect ${label}`,
            modal: true,
            width: 'min(520px, 95vw)',
            baseZIndex: 10000,
            data,
        });
    }
}
