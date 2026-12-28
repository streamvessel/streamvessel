import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { DialogService, DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { of, Subject } from 'rxjs';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { S3ConnectionComponent } from '../s3-connection/s3-connection.component';
import { S3LocalConnectionComponent } from '../s3-local-connection/s3-local-connection.component';
import { ConnectionEditor, openConnectionDialog } from './connection-editor';
import { spyObj } from '../../../../../testing/spy-obj';

describe('connection editor', () => {
    const connection = (type: ConnectionTypeEnum) => ({ connectionId: 'c1', connectionName: 'Prod', accessKey: 'k', secretKey: 's', serviceEndpoint: '', type }) as S3Connection;

    let closed: Subject<unknown>;
    let dialogService: MockedObject<DialogService>;

    beforeEach(() => {
        closed = new Subject();
        dialogService = spyObj<DialogService>('DialogService', ['open']);
        dialogService.open.mockReturnValue({ onClose: closed } as unknown as DynamicDialogRef);
    });

    it('opens the form that matches where the connection is kept, with its data and its ref', () => {
        const ref = openConnectionDialog(dialogService, ConnectionTypeEnum.cloud, 'Edit connection parameters', { connection: connection(ConnectionTypeEnum.cloud) });
        const [component, config] = vi.mocked(dialogService.open).mock.lastCall as [
            unknown,
            DynamicDialogConfig
        ];
        expect(component).toBe(S3ConnectionComponent);
        expect(config.header).toBe('Edit connection parameters');
        expect(config.data.connection.connectionId).toBe('c1');
        expect(config.data.dialogRef).toBe(ref);

        openConnectionDialog(dialogService, ConnectionTypeEnum.local, 'Create new connection', { provider: 'minio' });
        const [local, created] = vi.mocked(dialogService.open).mock.lastCall as [
            unknown,
            DynamicDialogConfig
        ];
        expect(local).toBe(S3LocalConnectionComponent);
        expect(created.data.provider).toBe('minio');
    });

    it('announces a save, and stays quiet after a cancel', () => {
        const connections = spyObj('connections', ['getConnection']);
        connections.getConnection.mockReturnValue(of(connection(ConnectionTypeEnum.cloud)));
        TestBed.configureTestingModule({
            providers: [
                { provide: DialogService, useValue: dialogService },
                { provide: DynamicS3ConnectionService, useValue: connections },
            ],
        });
        const editor = TestBed.inject(ConnectionEditor);
        const saved: string[] = [];
        editor.saved$.subscribe(id => saved.push(id));

        editor.edit('c1');
        closed.next(undefined);
        expect(saved).toEqual([]);

        editor.edit('c1');
        closed.next({ connectionId: 'c1' });
        expect(saved).toEqual(['c1']);
    });

    // The storage provider manages a federated connection; the backend refuses its edit.
    it('opens no form for a federated connection', () => {
        const connections = spyObj<DynamicS3ConnectionService>('connections', ['getConnection']);
        connections.getConnection.mockReturnValue(of({ ...connection(ConnectionTypeEnum.cloud), credentialMode: 'federated' } as S3Connection));
        TestBed.configureTestingModule({
            providers: [
                { provide: DialogService, useValue: dialogService },
                { provide: DynamicS3ConnectionService, useValue: connections },
            ],
        });

        TestBed.inject(ConnectionEditor).edit('c1');

        expect(dialogService.open).not.toHaveBeenCalled();
    });
});
