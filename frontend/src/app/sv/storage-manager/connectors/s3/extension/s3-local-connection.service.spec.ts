import type { MockedObject } from 'vitest';
import { isS3Connection } from '../../../service/dto/connection';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of, throwError } from 'rxjs';
import { S3LocalConnectionService } from './s3-local-connection.service';
import { CredentialsStorageService } from '../../../service/credentials-storage.service';
import { S3LocalService } from './s3-local.service';
import { StsService } from './sts.service';
import { S3Connection } from '../../../service/dto/S3Connection';
import { DriveConnection } from '../../../service/dto/connection';
import { ScopedConnectionCreateError } from '../../../service/dto/CreatedBucket';
import { KeyValueStorage } from '../../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../../service/runtime/testing/fake-key-value-storage';
import { spyObj } from '../../../../../../testing/spy-obj';

describe('S3LocalConnectionService', () => {
    let service: S3LocalConnectionService;
    let storage: MockedObject<CredentialsStorageService>;
    let s3Local: MockedObject<S3LocalService>;
    let sts: MockedObject<StsService>;

    // Virtual-hosted DO Spaces URL: the bucket is baked into the host.
    const DO_BUCKET_ENDPOINT = 'https://mybucket.nyc3.digitaloceanspaces.com';
    const DO_SERVICE_ENDPOINT = 'https://nyc3.digitaloceanspaces.com';

    function connection(overrides: Partial<S3Connection> = {}): S3Connection {
        return {
            connectionId: 'c1',
            serviceEndpoint: DO_BUCKET_ENDPOINT,
            accessKey: 'AK',
            secretKey: 'SK',
            bucketPath: '',
            ...overrides,
        } as S3Connection;
    }

    beforeEach(() => {
        storage = spyObj<CredentialsStorageService>('CredentialsStorageService', ['getS3', 'getAll', 'put', 'remove']);
        s3Local = spyObj<S3LocalService>('S3LocalService', ['getBucketsOfConnection', 'probeScopedConnection', 'createBucket']);
        sts = spyObj<StsService>('StsService', ['getCredentials']);

        TestBed.configureTestingModule({
            providers: [
                S3LocalConnectionService,
                { provide: CredentialsStorageService, useValue: storage },
                { provide: S3LocalService, useValue: s3Local },
                { provide: StsService, useValue: sts },
            ],
        });
        service = TestBed.inject(S3LocalConnectionService);
    });

    describe('createBucket', () => {
        it('creates on the connection it reads', async () => {
            storage.getS3.mockResolvedValue(connection({ serviceEndpoint: DO_SERVICE_ENDPOINT }));
            s3Local.createBucket.mockReturnValue(of({ name: 'fresh', cors: null }));

            await firstValueFrom(service.createBucket('c1', { name: 'fresh', region: 'nyc3' }));

            expect(s3Local.createBucket).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'c1' }), 'fresh', 'nyc3');
        });

        // The bucket would sit outside the one the connection is limited to.
        it('refuses a scoped connection without asking the provider', async () => {
            storage.getS3.mockResolvedValue(connection({ serviceEndpoint: DO_SERVICE_ENDPOINT, bucketPath: 'photos/team/' }));

            await expect(firstValueFrom(service.createBucket('c1', { name: 'fresh' }))).rejects.toEqual(expect.any(ScopedConnectionCreateError));
            expect(s3Local.createBucket).not.toHaveBeenCalled();
        });

        it('says a record deleted in another window no longer exists', async () => {
            storage.getS3.mockResolvedValue(null);

            await expect(firstValueFrom(service.createBucket('c1', { name: 'fresh' }))).rejects.toThrowError(/no longer exists/);
        });
    });

    describe('testConnection endpoint-bucket scope detection', () => {
        it('attaches the scope when the response carries x-amz-bucket-region', async () => {
            s3Local.getBucketsOfConnection.mockReturnValue(of({ region: '',
                buckets: [],
                headers: { 'x-amz-bucket-region': 'nyc3' },
            }));

            service.testConnection(connection()).subscribe(result => {
                expect(result.endpointBucketScope).toEqual({
                    correctedEndpoint: DO_SERVICE_ENDPOINT,
                    extractedBucket: 'mybucket',
                    style: 'virtual',
                });
                ;
            });
        });

        // The connection form strips `provider` from the test payload and saved connections never
        // persist it. Before the endpoint-derived fallback, provider defaulted to 'aws' here, the
        // DO host failed the amazonaws.com suffix check, and the banner never fired for any
        // non-AWS provider — the whole feature was AWS-only by accident.
        it('derives the provider from the endpoint when the payload has none', async () => {
            s3Local.getBucketsOfConnection.mockReturnValue(of({ region: '',
                buckets: [],
                headers: { 'x-amz-bucket-region': 'nyc3' },
            }));
            const payload = connection();
            expect((payload as any).provider).toBeUndefined();

            service.testConnection(payload).subscribe(result => {
                expect(result.endpointBucketScope?.extractedBucket).toBe('mybucket');
                ;
            });
        });

        it('leaves the result untouched for a canonical service endpoint', async () => {
            s3Local.getBucketsOfConnection.mockReturnValue(of({ region: '',
                buckets: [],
                headers: { 'x-amz-bucket-region': 'nyc3' },
            }));

            service.testConnection(connection({ serviceEndpoint: DO_SERVICE_ENDPOINT })).subscribe(result => {
                expect(result.endpointBucketScope).toBeUndefined();
                ;
            });
        });

        it('leaves the result untouched when no bucket-scope signal is present', async () => {
            s3Local.getBucketsOfConnection.mockReturnValue(of({ region: '', buckets: ['a'], headers: {} }));

            service.testConnection(connection()).subscribe(result => {
                expect(result.endpointBucketScope).toBeUndefined();
                ;
            });
        });

        it('carries the region the probe succeeded in onto the result', async () => {
            s3Local.getBucketsOfConnection.mockReturnValue(of({ buckets: ['a'], headers: {}, region: 'eu-central-1' }));

            service.testConnection(connection()).subscribe(result => {
                expect(result.region).toBe('eu-central-1');
                ;
            });
        });

        // A bucket-scoped endpoint frequently makes the test FAIL rather than succeed, and that is
        // exactly when the fix is most useful. Errors bypass map(), so this needs its own hook.
        it('annotates the error when a failed test reveals a bucket-scoped endpoint', async () => {
            // Real SDK error shape: Code/Resource off the parsed XML body, headers off $response.
            const err: any = new Error('no such bucket');
            err.name = 'NoSuchBucket';
            err.Code = 'NoSuchBucket';
            err.Resource = '/mybucket';
            err.$response = { headers: {} };
            s3Local.getBucketsOfConnection.mockReturnValue(throwError(() => err));

            service.testConnection(connection()).subscribe({
                error: caught => {
                    expect(caught.endpointBucketScope).toEqual({
                        correctedEndpoint: DO_SERVICE_ENDPOINT,
                        extractedBucket: 'mybucket',
                        style: 'virtual',
                    });
                    ;
                },
            });
        });

        it('rethrows an unrelated error without annotating it', async () => {
            const err: any = new Error("Can't connect to host");
            err.name = 'HostNameError';
            err.$response = { headers: {} };
            s3Local.getBucketsOfConnection.mockReturnValue(throwError(() => err));

            service.testConnection(connection()).subscribe({
                error: caught => {
                    expect(caught.endpointBucketScope).toBeUndefined();
                    expect(caught.name).toBe('HostNameError');
                    ;
                },
            });
        });

        it('attaches the scope on the scoped-probe path too', async () => {
            s3Local.probeScopedConnection.mockReturnValue(of({
                result: { mode: 'scoped' as const, bucket: 'other', prefix: '' },
                envelope: { headers: { 'x-amz-bucket-region': 'nyc3' } },
            }));

            service.testConnection(connection({ bucketPath: 'other' })).subscribe(result => {
                expect(result.endpointBucketScope?.extractedBucket).toBe('mybucket');
                ;
            });
        });
    });
});

describe('S3LocalConnectionService over the real store', () => {
    let service: S3LocalConnectionService;
    let store: CredentialsStorageService;

    const drive: DriveConnection = {
        connectionId: 'd1', connectionName: 'd', connector: 'drive',
        account: 'a@b.c', grantedRootIds: [],
    };

    beforeEach(() => {
        TestBed.configureTestingModule({
            providers: [
                S3LocalConnectionService,
                CredentialsStorageService,
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: S3LocalService, useValue: spyObj<S3LocalService>('S3LocalService', ['getBucketsOfConnection', 'probeScopedConnection']) },
                { provide: StsService, useValue: spyObj<StsService>('StsService', ['getCredentials']) },
            ],
        });
        service = TestBed.inject(S3LocalConnectionService);
        store = TestBed.inject(CredentialsStorageService);
    });

    // newConnection's field whitelist would launder a record with no keys into an S3
    // shape, and isS3Connection would then say yes to it. Only S3 records go through it.
    it('lists a record from another connector as it was stored', async () => {
        await store.put('d1', drive);
        expect(await firstValueFrom(service.getConnections())).toEqual([drive]);
    });

    it('returns null for a Drive record by id', async () => {
        await store.put('d1', drive);
        expect(await firstValueFrom(service.getConnection('d1'))).toBeNull();
    });

    it('reports a Drive record as held by this device', async () => {
        await store.put('d1', drive);
        expect(await firstValueFrom(service.holdsConnection('d1'))).toBe(true);
    });

    it('reports an unknown id as not held', async () => {
        expect(await firstValueFrom(service.holdsConnection('nope'))).toBe(false);
    });

    // createConnection mints the id itself, so the widened result must carry that same uuid back
    // rather than whatever (or nothing) the caller passed in.
    it('reports the uuid it minted as connectionId, and no CORS outcomes', async () => {
        const result = await firstValueFrom(service.createConnection({
            connectionName: 'n', accessKey: 'AK', secretKey: 'SK', serviceEndpoint: 'e',
        } as S3Connection));

        expect(result.corsOutcomes).toEqual([]);
        expect(result.connectionId).toBeTruthy();
        const stored = await store.getS3(result.connectionId);
        expect(stored.connectionId).toBe(result.connectionId);
    });

    it('still returns a record that has no connector', async () => {
        await store.put('s1', { connectionId: 's1', connectionName: 'n', accessKey: 'AK',
            secretKey: 'SK', serviceEndpoint: 'e' } as S3Connection);
        const list = await firstValueFrom(service.getConnections());
        expect(list.length).toBe(1);
        expect(isS3Connection(list[0]) ? list[0].accessKey : null).toBe('AK');
    });
});
