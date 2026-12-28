import { Injectable } from '@angular/core';
import { DialogService, DynamicDialogRef } from 'primeng/dynamicdialog';
import { CreateBucketData, CreateBucketDialogComponent } from './create-bucket-dialog.component';

/** Module-scoped, like the other dialog openers in SvModule.providers. */
@Injectable()
export class CreateBucketDialogService {

    constructor(private dialogService: DialogService) {
    }

    /** Closes with the `CreatedBucket`, or with nothing when the user backs out. */
    open(data: CreateBucketData): DynamicDialogRef {
        return this.dialogService.open(CreateBucketDialogComponent, {
            header: 'New bucket',
            modal: true,
            width: 'min(28rem, 95vw)',
            // PrimeNG's own Escape closes whatever `closable` says, which would drop a create in
            // flight: the bucket made, but nothing selected. The component owns Escape instead.
            closeOnEscape: false,
            data,
        });
    }
}
