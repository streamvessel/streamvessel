import { Injectable } from '@angular/core';
import { DialogService, DynamicDialogRef } from 'primeng/dynamicdialog';
import { RecordingsArchiveComponent, RecordingsArchiveData } from './recordings-archive.component';

/** Module-scoped, like the other dialog openers in SvModule.providers. */
@Injectable()
export class RecordingsArchiveDialogService {

    constructor(private dialogService: DialogService) {
    }

    open(data: RecordingsArchiveData): DynamicDialogRef {
        return this.dialogService.open(RecordingsArchiveComponent, {
            header: `Automatic archive: ${data.connection.connectionName}`,
            modal: true,
            width: 'min(640px, 95vw)',
            baseZIndex: 10000,
            data,
        });
    }
}
