import { inject, Injectable, Injector, Type } from '@angular/core';
import { DialogService, DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { EMPTY, Observable, Subject, switchMap, take } from 'rxjs';
import { ConnectionType, ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { S3ConnectionComponent } from '../s3-connection/s3-connection.component';
import { S3LocalConnectionComponent } from '../s3-local-connection/s3-local-connection.component';
import { canEditConnection } from '../../connectors/connection-types';

export const CONNECTION_DIALOG: DynamicDialogConfig = {
    modal: true,
    width: 'min(720px, 95vw)',
    height: 'auto',
    contentStyle: { overflow: 'auto' },
    draggable: true,
    baseZIndex: 10000,
    position: 'center',
};

/** Opens the S3 connection form kept where `type` says. It closes with `{ connectionId }` on save, or with nothing. */
export function openConnectionDialog(
    dialogService: DialogService, type: ConnectionType | undefined, header: string, data: Record<string, unknown>,
): DynamicDialogRef {
    const config: DynamicDialogConfig = { ...CONNECTION_DIALOG, header, data: { ...data } };
    const component: Type<unknown> = type === ConnectionTypeEnum.cloud ? S3ConnectionComponent : S3LocalConnectionComponent;
    const ref = dialogService.open(component, config);
    // Both forms read their ref from here to route Cancel and Save through closeDialog.
    config.data.dialogRef = ref;
    return ref;
}

/** The edit dialog for a place that holds only the connection's id, such as an explorer. */
@Injectable({ providedIn: 'root' })
export class ConnectionEditor {

    private readonly injector = inject(Injector);
    private readonly saves = new Subject<string>();

    /** The id of each connection saved here, for whoever resolved a place from it. */
    readonly saved$: Observable<string> = this.saves.asObservable();

    edit(connectionId: string): void {
        // Looked up on use: an explorer constructs this without a dialog service of its own.
        this.injector.get(DynamicS3ConnectionService).getConnection(connectionId).pipe(
            take(1),
            // A caller offers Edit only where `canEditConnection` allows it; this holds for one that
            // did not ask, since the backend refuses a federated connection's edit.
            switchMap(connection => !canEditConnection(connection) ? EMPTY : openConnectionDialog(
                this.injector.get(DialogService), connection.type, 'Edit connection parameters', { connection }).onClose),
            take(1),
        ).subscribe(result => {
            if (result) {
                this.saves.next(connectionId);
            }
        });
    }
}
