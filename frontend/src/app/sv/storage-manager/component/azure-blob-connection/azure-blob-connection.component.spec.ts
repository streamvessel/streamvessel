import type { MockedObject } from 'vitest';
import { HttpErrorResponse } from '@angular/common/http';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { MessageService } from 'primeng/api';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { of, Subject, throwError } from 'rxjs';
import { AzureBlobConnectionComponent } from './azure-blob-connection.component';
import { AzureAccountConnectionService } from '../../connectors/azure/azure-account-connection.service';
import { AzureBlobClientService } from '../../connectors/azure/azure-blob-client.service';
import { AzureBlobConnectionService } from '../../connectors/azure/azure-connection.service';
import { AzureSecretStore } from '../../connectors/azure/azure-secret.store';
import { AzureBlobConnection } from '../../service/dto/connection';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { HostAccessService } from '../../service/host-access.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { spyObj } from '../../../../../testing/spy-obj';

const SAS = 'sv=2021-12-02&ss=b&srt=sco&sp=rl&sig=abc';

describe('AzureBlobConnectionComponent', () => {
    let client: MockedObject<AzureBlobClientService>;
    let device: MockedObject<AzureBlobConnectionService>;
    let account: MockedObject<AzureAccountConnectionService>;
    let hostAccess: MockedObject<HostAccessService>;
    let messages: MockedObject<MessageService>;
    let analytics: MockedObject<AnalyticsService>;
    let ref: MockedObject<DynamicDialogRef>;

    beforeEach(() => {
        client = spyObj<AzureBlobClientService>('AzureBlobClientService', ['sendWith']);
        client.sendWith.mockResolvedValue(new Response(''));
        device = spyObj<AzureBlobConnectionService>('AzureBlobConnectionService', ['create', 'update']);
        device.create.mockReturnValue(of('d1'));
        account = spyObj<AzureAccountConnectionService>('AzureAccountConnectionService', ['test', 'create', 'update']);
        account.test.mockReturnValue(of({ mode: 'unscoped', buckets: [] }));
        account.create.mockReturnValue(of({ corsOutcomes: [], connectionId: 'a1' }));
        account.update.mockReturnValue(of([]));
        hostAccess = spyObj<HostAccessService>('HostAccessService', ['ensureOrigins', 'originsGranted']);
        hostAccess.ensureOrigins.mockResolvedValue(true);
        messages = spyObj<MessageService>('MessageService', ['add']);
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackConnectionCreate', 'trackConnectionUpdate']);
        ref = spyObj<DynamicDialogRef>('DynamicDialogRef', ['close']);
    });

    function open(place: ConnectionTypeEnum, connection?: Partial<AzureBlobConnection>) {
        TestBed.configureTestingModule({
            declarations: [AzureBlobConnectionComponent],
            imports: [FormsModule],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: AzureBlobClientService, useValue: client },
                { provide: AzureBlobConnectionService, useValue: device },
                { provide: AzureAccountConnectionService, useValue: account },
                { provide: AzureSecretStore, useValue: spyObj<AzureSecretStore>('AzureSecretStore', ['get']) },
                { provide: HostAccessService, useValue: hostAccess },
                { provide: MessageService, useValue: messages },
                { provide: AnalyticsService, useValue: analytics },
                { provide: DynamicDialogRef, useValue: ref },
                { provide: DynamicDialogConfig, useValue: { data: { place, connection } } },
            ],
        });
        // Only the class is under test; the form's controls are PrimeNG's.
        TestBed.overrideComponent(AzureBlobConnectionComponent, { set: { template: '' } });
        const component = TestBed.createComponent(AzureBlobConnectionComponent).componentInstance;
        if (!connection) {
            component.accountName = 'acct1';
            component.connectionName = 'Logs';
            component.secretChanged(SAS);
        }
        return component;
    }

    it('tests a device connection against Azure itself, after its host grant', async () => {
        const component = open(ConnectionTypeEnum.local);
        await component.test();
        component.save();

        expect(hostAccess.ensureOrigins).toHaveBeenCalled();
        expect(client.sendWith).toHaveBeenCalledTimes(1);
        expect(account.test).not.toHaveBeenCalled();
        expect(ref.close).toHaveBeenCalledWith('d1');
        expect(analytics.trackConnectionCreate)
            .toHaveBeenCalledWith(ConnectionTypeEnum.local, undefined, false, undefined, 'azure');
    });

    it('tests and saves an account connection on the backend, asking for no host grant', async () => {
        const component = open(ConnectionTypeEnum.cloud);
        await component.test();
        expect(component.tested).toBe(true);
        component.save();

        expect(hostAccess.ensureOrigins).not.toHaveBeenCalled();
        expect(client.sendWith).not.toHaveBeenCalled();
        expect(device.create).not.toHaveBeenCalled();
        expect(account.create).toHaveBeenCalledWith({
            connectionName: 'Logs', accountName: 'acct1', endpoint: 'https://acct1.blob.core.windows.net',
            container: '', auth: 'sas', secret: SAS, corsAllowed: true,
        });
        expect(ref.close).toHaveBeenCalledWith('a1');
    });

    it('saves the connection and says so when only its CORS rule was refused', async () => {
        account.create.mockReturnValue(of({
            corsOutcomes: [{ bucket: 'logs', status: 'FAILED', error: 'no permission' }], connectionId: 'a1',
        }));
        const component = open(ConnectionTypeEnum.cloud);
        await component.test();
        component.save();

        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
        expect(ref.close).toHaveBeenCalledWith('a1');
    });

    it('keeps the stored secret of an account edit while the account is the same, whichever kind it is', () => {
        const component = open(ConnectionTypeEnum.cloud, {
            connectionId: 'c1', connectionName: 'Logs', accountName: 'acct1',
            endpoint: 'https://acct1.blob.core.windows.net',
        });

        component.authChanged('key');
        expect(component.keepsStoredSecret).toBe(true);
        component.accountName = 'other';
        expect(component.keepsStoredSecret).toBe(false);
        expect(component.complete()).toBe(false);
    });

    it('says in words what the backend refused', async () => {
        const refused = (error: unknown) => throwError(() => new HttpErrorResponse({ status: 400, error }));
        const component = open(ConnectionTypeEnum.cloud);

        account.test.mockReturnValue(refused({
            fieldErrors: [{ field: 'serviceEndpoint', errorCode: 'InvalidServiceEndpoint' }] }));
        await component.test();
        expect(component.error).toContain('public https:// address');
        expect(component.tested).toBe(false);

        for (const [field, errorCode, words] of [
            ['secretKey', 'InvalidAzureSecret', 'neither a SAS token nor an account key'],
            ['secretKey', 'SignatureDoesNotMatch', 'may have expired'],
            ['secretKey', 'SecretRequired', 'again'],
            ['serviceEndpoint', 'UnknownHost', 'Check the account name'],
        ]) {
            account.test.mockReturnValue(refused({ fieldErrors: [{ field, errorCode }] }));
            await component.test();
            expect(component.error).toContain(words);
        }

        account.test.mockReturnValue(refused({ provider: { status: 403, message: 'Signature did not match.' } }));
        await component.test();
        expect(component.error).toBe('Signature did not match.');
    });

    it('sends a pasted token to the address it came with, not the one typed before', () => {
        const component = open(ConnectionTypeEnum.local);
        component.endpoint = 'https://old-proxy.example';
        component.container = 'old';

        component.secretChanged(`https://acct2.blob.core.windows.net/?${SAS}`);
        expect(component).toMatchObject({ accountName: 'acct2', endpoint: '', container: '' });

        component.secretChanged(`http://127.0.0.1:10000/dev/logs?${SAS}`);
        expect(component).toMatchObject({
            accountName: 'dev', endpoint: 'http://127.0.0.1:10000/dev', container: 'logs', showAdvanced: true,
        });
    });

    it('says in words what a pasted token allows, and what will not work with it', () => {
        const component = open(ConnectionTypeEnum.cloud);
        expect(component.sasView).toMatchObject({ tone: 'ok', headline: 'Read-only · Whole account', problem: '' });
        expect(component.sasView!.abilities).toEqual([
            { label: 'List', allowed: true }, { label: 'Read', allowed: true },
            { label: 'Write', allowed: false }, { label: 'Delete', allowed: false },
        ]);

        component.secretChanged('sr=c&sp=w&sig=abc');
        expect(component.sasView).toMatchObject({ tone: 'warn', headline: 'Limited access · One container' });
        expect(component.sasView!.problem).toContain('neither list nor read');

        component.secretChanged('sr=c&sp=rl&se=2020-01-01T00:00:00Z&sig=abc');
        expect(component.sasView).toMatchObject({ tone: 'danger', headline: 'Read-only · One container · Expired Jan 1, 2020' });
        expect(component.sasView!.problem).toContain('expired');

        component.secretChanged('not a token');
        expect(component.sasView).toBeNull();
        component.authChanged('key');
        expect(component.sasView).toBeNull();
    });

    it('asks for the container of a container token before it can be tested', () => {
        const component = open(ConnectionTypeEnum.cloud);
        component.secretChanged('sr=c&sp=rl&sig=abc');
        expect(component.containerRequired).toBe(true);
        expect(component.complete()).toBe(false);
        component.container = 'logs';
        expect(component.complete()).toBe(true);
    });

    it('says the box may stay empty only while it keeps the stored secret', () => {
        const component = open(ConnectionTypeEnum.cloud, {
            connectionId: 'c1', connectionName: 'Logs', accountName: 'acct1',
            endpoint: 'https://acct1.blob.core.windows.net',
        });
        expect(component.secretPlaceholder).toContain('replace');
        component.accountName = 'other';
        expect(component.secretPlaceholder).toContain('Paste a SAS token');
    });

    it('is busy saving, not testing, while Save runs', async () => {
        const saved = new Subject<{ corsOutcomes: never[]; connectionId: string }>();
        account.create.mockReturnValue(saved);
        const component = open(ConnectionTypeEnum.cloud);
        await component.test();
        expect(component).toMatchObject({ busy: false, saving: false });
        component.save();
        expect(component).toMatchObject({ busy: true, saving: true });
        saved.error(new Error('down'));
        expect(component).toMatchObject({ busy: false, saving: false });
        expect(component.error).toBeTruthy();
    });
});
