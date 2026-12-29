import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { AzureAccountConnectionService, AzureAccountFields } from './azure-account-connection.service';
import { AzureBlobConnection, Connection } from '../../service/dto/connection';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { S3BackendConnectionService } from '../s3/backend/s3-backend-connection.service';

const FIELDS: AzureAccountFields = {
    connectionName: ' Logs ', accountName: 'acct', endpoint: 'https://acct.blob.core.windows.net',
    container: 'logs', auth: 'sas', secret: 'sv=1&sig=x', corsAllowed: true,
};

describe('AzureAccountConnectionService', () => {
    let service: AzureAccountConnectionService;
    let http: HttpTestingController;

    beforeEach(() => {
        TestBed.configureTestingModule({ imports: [HttpClientTestingModule] });
        service = TestBed.inject(AzureAccountConnectionService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('creates it in the backend\'s own shape', () => {
        let id: string | undefined;
        service.create(FIELDS).subscribe(result => id = result.connectionId);

        const request = http.expectOne('/be/api/s3/connections');
        expect(request.request.method).toBe('POST');
        expect(request.request.body).toEqual({
            type: ConnectionTypeEnum.cloud, connector: 'azure', connectionName: 'Logs', accessKey: 'acct',
            secretKey: 'sv=1&sig=x', newSecretKey: true, serviceEndpoint: 'https://acct.blob.core.windows.net',
            bucketPath: 'logs', corsAllowed: true,
        });
        request.flush({ connection: { connectionId: 'c9' }, corsOutcomes: [] });
        expect(id).toBe('c9');
    });

    it('keeps the stored secret on an edit without one, and clears a container left blank', () => {
        const existing = { connectionId: 'c1' } as AzureBlobConnection;
        service.update(existing, { ...FIELDS, secret: undefined, container: '' }).subscribe();

        const request = http.expectOne('/be/api/s3/connections/c1');
        expect(request.request.method).toBe('PUT');
        expect(request.request.body.newSecretKey).toBe(false);
        expect('secretKey' in request.request.body).toBe(false);
        expect(request.request.body.bucketPath).toBe('');
        request.flush([]);
    });

    it('keeps the folder a connection is held to, unless the container changes', () => {
        const existing = { connectionId: 'c1', container: 'logs', bucketPath: 'logs/team/' } as unknown as AzureBlobConnection;
        service.update(existing, FIELDS).subscribe();
        service.update(existing, { ...FIELDS, container: 'other' }).subscribe();

        const requests = http.match('/be/api/s3/connections/c1');
        expect(requests.map(r => r.request.body.bucketPath)).toEqual(['logs/team/', 'other']);
        requests.forEach(r => r.flush([]));
    });

    it('tests an edit with the stored secret, by the connection\'s id', () => {
        service.test({ ...FIELDS, secret: undefined }, { connectionId: 'c1' } as AzureBlobConnection).subscribe();

        const request = http.expectOne('/be/api/s3/connections?checkConnection=true');
        expect(request.request.body).toEqual(expect.objectContaining({ connectionId: 'c1', newSecretKey: false }));
        request.flush({ mode: 'unscoped', buckets: [] });
    });

    it('lists its rows with the Azure names, and leaves the S3 ones alone', () => {
        let rows: Connection[] = [];
        TestBed.inject(S3BackendConnectionService).getConnections().subscribe(list => rows = list);

        http.expectOne('/be/api/s3/connections').flush([
            { connectionId: 'c1', connector: 'azure', accessKey: 'acct', secretKey: '***',
              serviceEndpoint: 'https://acct.blob.core.windows.net', bucketPath: 'logs' },
            { connectionId: 'c2', connector: 's3', accessKey: 'AK', serviceEndpoint: '' },
        ]);

        expect(rows[0]).toEqual(expect.objectContaining({
            type: ConnectionTypeEnum.cloud, accountName: 'acct', container: 'logs',
            endpoint: 'https://acct.blob.core.windows.net',
        }));
        expect(rows[1]).toEqual({
            connectionId: 'c2', connector: 's3', accessKey: 'AK', serviceEndpoint: '', type: ConnectionTypeEnum.cloud,
        } as Connection);
    });
});
