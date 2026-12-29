import type { MockedObject } from 'vitest';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { firstValueFrom, of, throwError } from 'rxjs';
import { DynamicS3ConnectionService } from './dynamic-s3-connection.service';
import { LocalDisk } from '../../../service/runtime/local-disk';
import { S3BackendConnectionService } from '../connectors/s3/backend/s3-backend-connection.service';
import { S3LocalConnectionService } from '../connectors/s3/extension/s3-local-connection.service';
import { AuthService } from '../../../service/auth.service';
import { AnalyticsService } from '../../../service/analytics.service';
import { S3StateService } from './s3-state.service';
import { BucketRegionCacheService } from '../connectors/s3/extension/bucket-region-cache.service';
import { ConnectionTypeEnum, S3Connection } from './dto/S3Connection';
import { environment } from '../../../../environments/environment';
import { CorsOutcome } from './dto/CorsOutcome';
import { ConnectionTypeResolver } from './connection-type-resolver';
import { BehaviorSubject } from 'rxjs';
import { spyObj } from '../../../../testing/spy-obj';

import { FeaturesService } from '../../../service/features.service';
import { thisPcConnection } from '../connectors/disk/disk-enabled';
import { THIS_PC_ID } from '../connectors/disk/disk-ids';
import { isBuiltIn, userConnections } from './dto/connection';

describe('DynamicS3ConnectionService', () => {
    let service: DynamicS3ConnectionService;
    let analyticsService: MockedObject<AnalyticsService>;
    let backendConnectionService: MockedObject<S3BackendConnectionService>;
    let localConnectionService: MockedObject<S3LocalConnectionService>;
    let stateService: MockedObject<S3StateService>;
    let bucketRegionCache: MockedObject<BucketRegionCacheService>;
    let authService: MockedObject<AuthService>;
    let accountReady$: BehaviorSubject<boolean>;
    let types: MockedObject<ConnectionTypeResolver>;

    let originalTarget: string;

    const cloudConnection: S3Connection = {
        connectionName: 'test',
        accessKey: 'key',
        secretKey: 'secret',
        serviceEndpoint: 'http://localhost',
        type: ConnectionTypeEnum.cloud
    };

    const localConnection: S3Connection = {
        ...cloudConnection,
        type: ConnectionTypeEnum.local
    };

    // Whether main serves the disk, as the preload tells the page (`LocalDisk.available`).
    const localDiskSeam = { available: true } as LocalDisk;

    beforeEach(() => {
        originalTarget = environment.target;
        environment.target = 'web';

        analyticsService = spyObj<AnalyticsService>('AnalyticsService', [
            'trackConnectionCreate', 'trackConnectionUpdate', 'trackConnectionTestFailed', 'trackConnectionTestSucceeded',
            'trackConnectionDelete', 'trackCorsApply', 'trackCreateBucket'
        ]);
        backendConnectionService = spyObj<S3BackendConnectionService>('S3BackendConnectionService', [
            'createConnection', 'updateConnection', 'testConnection', 'deleteConnection', 'setCorsForAllBuckets', 'getConnections',
            'getConnection', 'getBuckets', 'createBucket'
        ]);
        localConnectionService = spyObj<S3LocalConnectionService>('S3LocalConnectionService', [
            'createConnection', 'updateConnection', 'testConnection', 'deleteConnection', 'getConnections', 'getConnection', 'getBuckets',
            'createBucket'
        ]);
        accountReady$ = new BehaviorSubject<boolean>(false);
        authService = spyObj<AuthService>('AuthService', ['isUserLoggedIn'], { accountReady$ });
        authService.isUserLoggedIn.mockReturnValue(of(false));
        types = spyObj<ConnectionTypeResolver>('ConnectionTypeResolver', ['typeOf']);
        types.typeOf.mockReturnValue(of(ConnectionTypeEnum.cloud));
        stateService = spyObj<S3StateService>('S3StateService', ['clearConnectionState']);
        stateService.clearConnectionState.mockResolvedValue(undefined);
        bucketRegionCache = spyObj<BucketRegionCacheService>('BucketRegionCacheService', ['clearConnection']);
        bucketRegionCache.clearConnection.mockResolvedValue(undefined);

        TestBed.configureTestingModule({
            providers: [
                DynamicS3ConnectionService,
                { provide: S3BackendConnectionService, useValue: backendConnectionService },
                { provide: S3LocalConnectionService, useValue: localConnectionService },
                { provide: AuthService, useValue: authService },
                { provide: ConnectionTypeResolver, useValue: types },
                { provide: AnalyticsService, useValue: analyticsService },
                { provide: S3StateService, useValue: stateService },
                { provide: BucketRegionCacheService, useValue: bucketRegionCache },
                { provide: LocalDisk, useValue: localDiskSeam },
            ]
        });

        service = TestBed.inject(DynamicS3ConnectionService);
    });

    afterEach(() => {
        environment.target = originalTarget;
    });

    describe('createConnection', () => {
        it('should track s3_connection_create with cloud type on success', () => new Promise<void>(resolve => {
            backendConnectionService.createConnection.mockReturnValue(of({ corsOutcomes: [], connectionId: 'server-1' }));

            service.createConnection(cloudConnection).subscribe(() => {
                // Provider is optional and forwarded as the second arg.
                // Callers that don't pass it produce undefined, which is intentional.
                // scoped=false because cloudConnection has no bucketPath.
                expect(analyticsService.trackConnectionCreate).toHaveBeenCalledWith(ConnectionTypeEnum.cloud, undefined, false, false);
                resolve();
            });
        }));

        it('should track s3_connection_create with local type on success', () => new Promise<void>(resolve => {
            localConnectionService.createConnection.mockReturnValue(of({ corsOutcomes: [], connectionId: 'local-1' }));

            service.createConnection(localConnection).subscribe(() => {
                expect(analyticsService.trackConnectionCreate).toHaveBeenCalledWith(ConnectionTypeEnum.local, undefined, false, false);
                resolve();
            });
        }));

        it('should forward provider to trackConnectionCreate when supplied', () => new Promise<void>(resolve => {
            localConnectionService.createConnection.mockReturnValue(of({ corsOutcomes: [], connectionId: 'local-1' }));

            service.createConnection(localConnection, 'aws').subscribe(() => {
                expect(analyticsService.trackConnectionCreate).toHaveBeenCalledWith(ConnectionTypeEnum.local, 'aws', false, false);
                resolve();
            });
        }));

        it('should track scoped=true when connection has a bucketPath', () => new Promise<void>(resolve => {
            const scopedConnection: S3Connection = { ...localConnection, bucketPath: 'my-bucket/prefix' };
            localConnectionService.createConnection.mockReturnValue(of({ corsOutcomes: [], connectionId: 'local-1' }));

            service.createConnection(scopedConnection, 'aws').subscribe(() => {
                expect(analyticsService.trackConnectionCreate).toHaveBeenCalledWith(ConnectionTypeEnum.local, 'aws', true, false);
                resolve();
            });
        }));

        // On AWS a role ARN is what makes it assume; off AWS (MinIO) the switch alone does.
        it('reports assume_role=true only when the toggle is on and a role ARN is set', () => new Promise<void>(resolve => {
            const withRole: S3Connection = { ...localConnection, assumeRole: true, roleArn: 'arn:aws:iam::123456789012:role/r' };
            localConnectionService.createConnection.mockReturnValue(of({ corsOutcomes: [], connectionId: 'local-1' }));

            service.createConnection(withRole, 'aws').subscribe(() => {
                expect(analyticsService.trackConnectionCreate).toHaveBeenCalledWith(ConnectionTypeEnum.local, 'aws', false, true);
                service.createConnection({ ...withRole, roleArn: '', serviceEndpoint: '' }, 'aws').subscribe(() => {
                    expect(analyticsService.trackConnectionCreate).toHaveBeenCalledWith(ConnectionTypeEnum.local, 'aws', false, false);
                    resolve();
                });
            });
        }));

        // The dispatcher itself must not narrow or drop either field — it only adds analytics
        // tracking on top of whichever concrete's Observable it selected.
        it('passes the widened shape straight through for a cloud connection', () => new Promise<void>(resolve => {
            const outcomes: CorsOutcome[] = [{ bucket: 'photos', status: 'FAILED', error: 'AccessDenied' }];
            backendConnectionService.createConnection.mockReturnValue(of({ corsOutcomes: outcomes, connectionId: 'server-1' }));

            service.createConnection(cloudConnection).subscribe(result => {
                expect(result).toEqual({ corsOutcomes: outcomes, connectionId: 'server-1' });
                resolve();
            });
        }));

        it('passes the widened shape straight through for a local connection', () => new Promise<void>(resolve => {
            backendConnectionService.createConnection.mockReturnValue(of({ corsOutcomes: [], connectionId: 'server-1' }));
            localConnectionService.createConnection.mockReturnValue(of({ corsOutcomes: [], connectionId: 'local-1' }));

            service.createConnection(localConnection).subscribe(result => {
                expect(result).toEqual({ corsOutcomes: [], connectionId: 'local-1' });
                resolve();
            });
        }));

        // An older backend cannot name the connection it made; the dispatcher must
        // not invent one or fail the create over its absence.
        it('passes an undefined connectionId through without throwing', () => new Promise<void>(resolve => {
            const outcomes: CorsOutcome[] = [{ bucket: 'photos', status: 'FAILED', error: 'AccessDenied' }];
            backendConnectionService.createConnection.mockReturnValue(of({ corsOutcomes: outcomes, connectionId: undefined }));

            service.createConnection(cloudConnection).subscribe(result => {
                expect(result).toEqual({ corsOutcomes: outcomes, connectionId: undefined });
                resolve();
            });
        }));
    });

    describe('updateConnection', () => {
        it('should track connection_update with cloud type on success', () => new Promise<void>(resolve => {
            backendConnectionService.updateConnection.mockReturnValue(of([]));

            service.updateConnection(cloudConnection).subscribe(() => {
                // scoped=false because cloudConnection has no bucketPath.
                expect(analyticsService.trackConnectionUpdate).toHaveBeenCalledWith(ConnectionTypeEnum.cloud, false, false);
                resolve();
            });
        }));

        it('should track connection_update with local type on success', () => new Promise<void>(resolve => {
            localConnectionService.updateConnection.mockReturnValue(of([]));

            service.updateConnection(localConnection).subscribe(() => {
                expect(analyticsService.trackConnectionUpdate).toHaveBeenCalledWith(ConnectionTypeEnum.local, false, false);
                // Cached hints outrank connection.region, so an edit must evict them.
                expect(bucketRegionCache.clearConnection).toHaveBeenCalledWith(localConnection.connectionId);
                resolve();
            });
        }));

        // get() re-reads storage on a memo miss, so a browse starting before the eviction lands
        // would re-memoise the very hint the edit is discarding.
        it('does not report success until the region-hint eviction has landed', fakeAsync(() => {
            let releaseClear: () => void;
            bucketRegionCache.clearConnection.mockReturnValue(new Promise<void>(r => releaseClear = r));
            const outcomes = [{ bucket: 'b1', status: 'FAILED' }] as CorsOutcome[];
            backendConnectionService.updateConnection.mockReturnValue(of(outcomes));

            let emitted: CorsOutcome[] | undefined;
            service.updateConnection(cloudConnection).subscribe(v => emitted = v);

            tick();
            expect(bucketRegionCache.clearConnection).toHaveBeenCalledWith(cloudConnection.connectionId);
            expect(emitted).toBeUndefined();

            releaseClear();
            tick();
            // The CORS payload must survive the chaining — the dialog renders it.
            expect(emitted).toEqual(outcomes);
        }));

        it('should track scoped=true on update when connection has a bucketPath', () => new Promise<void>(resolve => {
            const scopedConnection: S3Connection = { ...localConnection, bucketPath: 'my-bucket' };
            localConnectionService.updateConnection.mockReturnValue(of([]));

            service.updateConnection(scopedConnection).subscribe(() => {
                expect(analyticsService.trackConnectionUpdate).toHaveBeenCalledWith(ConnectionTypeEnum.local, true, false);
                resolve();
            });
        }));

        it('reports assume_role on update', () => new Promise<void>(resolve => {
            localConnectionService.updateConnection.mockReturnValue(of([]));

            service.updateConnection({ ...localConnection, assumeRole: true, roleArn: 'arn:aws:iam::123456789012:role/r' }).subscribe(() => {
                expect(analyticsService.trackConnectionUpdate).toHaveBeenCalledWith(ConnectionTypeEnum.local, false, true);
                resolve();
            });
        }));
    });

    describe('testConnection', () => {
        const minioConnection: S3Connection = {
            ...localConnection, serviceEndpoint: 'http://192.168.1.10:9000', bucketPath: 'backups', pathStyle: true,
        };

        it('reports the dimensions and the auto flag on a failure', () => {
            const err: any = new Error('x');
            err.name = 'HostNameError';
            localConnectionService.testConnection.mockReturnValue(throwError(() => err));

            service.testConnection(minioConnection, false, { provider: 'minio', context: 'edit', auto: true })
                .subscribe({ error: () => { } });

            expect(analyticsService.trackConnectionTestFailed).toHaveBeenCalledWith(ConnectionTypeEnum.local, 'HostNameError', 'minio', 'edit', {
                assume_role: false, scoped: true, path_style: true,
                endpoint_kind: 'ip_private', scheme: 'http', auto: true,
            });
        });

        it('reports a success with the same dimensions, and auto=false unless the caller says so', () => {
            localConnectionService.testConnection.mockReturnValue(of({ mode: 'scoped' as const, bucket: 'backups' } as any));

            service.testConnection(minioConnection, false, { provider: 'minio', context: 'create' }).subscribe();

            expect(analyticsService.trackConnectionTestSucceeded).toHaveBeenCalledWith(ConnectionTypeEnum.local, 'minio', 'create', {
                assume_role: false, scoped: true, path_style: true,
                endpoint_kind: 'ip_private', scheme: 'http', auto: false,
            });
            expect(analyticsService.trackConnectionTestFailed).not.toHaveBeenCalled();
        });

        it('should track s3_connection_test_failed with cloud type on error', () => new Promise<void>(resolve => {
            backendConnectionService.testConnection.mockReturnValue(throwError(() => new Error('fail')));

            service.testConnection(cloudConnection).subscribe({
                error: () => {
                    expect(analyticsService.trackConnectionTestFailed).toHaveBeenCalledWith(ConnectionTypeEnum.cloud, 'Error', undefined, undefined, expect.any(Object));
                    resolve();
                }
            });
        }));

        it('should track s3_connection_test_failed with local type on error', () => new Promise<void>(resolve => {
            localConnectionService.testConnection.mockReturnValue(throwError(() => new Error('fail')));

            service.testConnection(localConnection).subscribe({
                error: () => {
                    expect(analyticsService.trackConnectionTestFailed).toHaveBeenCalledWith(ConnectionTypeEnum.local, 'Error', undefined, undefined, expect.any(Object));
                    resolve();
                }
            });
        }));

        it('reports the failure code from the error the test threw', () => {
            const err: any = new Error('no bucket');
            err.name = 'NoSuchBucket';
            localConnectionService.testConnection.mockReturnValue(throwError(() => err));

            service.testConnection(localConnection).subscribe({ error: () => { } });

            expect(analyticsService.trackConnectionTestFailed)
                .toHaveBeenCalledWith(ConnectionTypeEnum.local, 'NoSuchBucket', undefined, undefined, expect.any(Object));
        });

        // The endpoint cannot stand in for the caller's provider: MinIO has no host grammar,
        // so inferring would book every MinIO failure to 'other' while its selections say 'minio'.
        it('reports the provider the caller passed, including one no endpoint could reveal', () => {
            localConnectionService.testConnection.mockReturnValue(throwError(() => new Error('fail')));

            service.testConnection({ ...localConnection, serviceEndpoint: '192.168.1.10:9000' }, false, { provider: 'minio', context: 'create' })
                .subscribe({ error: () => { } });

            expect(analyticsService.trackConnectionTestFailed)
                .toHaveBeenCalledWith(ConnectionTypeEnum.local, 'Error', 'minio', 'create', expect.any(Object));
        });

        // A wasabi endpoint saved under the 'Other…' tile must stay 'other'.
        it('does not let the endpoint override the provider the caller passed', () => {
            localConnectionService.testConnection.mockReturnValue(throwError(() => new Error('fail')));

            service.testConnection({ ...localConnection, serviceEndpoint: 's3.wasabisys.com' }, false, { provider: 'other', context: 'edit' })
                .subscribe({ error: () => { } });

            expect(analyticsService.trackConnectionTestFailed)
                .toHaveBeenCalledWith(ConnectionTypeEnum.local, 'Error', 'other', 'edit', expect.any(Object));
        });

        it('should NOT track s3_connection_test_failed on success', () => new Promise<void>(resolve => {
            backendConnectionService.testConnection.mockReturnValue(of({ mode: 'unscoped' as const, buckets: [] }));

            service.testConnection(cloudConnection).subscribe(() => {
                expect(analyticsService.trackConnectionTestFailed).not.toHaveBeenCalled();
                resolve();
            });
        }));
    });

    describe('deleteConnection', () => {
        it('deletes on the account and reports the cloud type for a connection this device has no record of', () => new Promise<void>(resolve => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.cloud));
            backendConnectionService.deleteConnection.mockReturnValue(of('deleted'));

            service.deleteConnection('conn-123').subscribe(() => {
                expect(backendConnectionService.deleteConnection).toHaveBeenCalledWith('conn-123');
                expect(localConnectionService.deleteConnection).not.toHaveBeenCalled();
                expect(analyticsService.trackConnectionDelete).toHaveBeenCalledWith(ConnectionTypeEnum.cloud, undefined);
                resolve();
            });
        }));

        // The device copy a promotion removes: the user moved a connection, they did not throw
        // one away, and counting it as a deletion makes every move read as an abandonment.
        it('still removes the record, but reports nothing, when it is part of a move', () => new Promise<void>(resolve => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.local));
            localConnectionService.deleteConnection.mockReturnValue(of('deleted'));

            service.deleteConnection('conn-123', { partOfMove: true }).subscribe(() => {
                expect(localConnectionService.deleteConnection).toHaveBeenCalledWith('conn-123');
                expect(analyticsService.trackConnectionDelete).not.toHaveBeenCalled();
                // Only the event is suppressed: the record's saved state goes with it either way.
                expect(stateService.clearConnectionState).toHaveBeenCalledWith('conn-123');
                resolve();
            });
        }));

        it('deletes on this device and reports the local type for a connection it holds', () => new Promise<void>(resolve => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.local));
            localConnectionService.deleteConnection.mockReturnValue(of('deleted'));

            service.deleteConnection('conn-123').subscribe(() => {
                expect(localConnectionService.deleteConnection).toHaveBeenCalledWith('conn-123');
                expect(backendConnectionService.deleteConnection).not.toHaveBeenCalled();
                expect(analyticsService.trackConnectionDelete).toHaveBeenCalledWith(ConnectionTypeEnum.local, undefined);
                resolve();
            });
        }));

        // Every connector's records are deleted here, and only the caller knows which one this was.
        it('reports the connector the caller names', () => new Promise<void>(resolve => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.local));
            localConnectionService.deleteConnection.mockReturnValue(of('deleted'));

            service.deleteConnection('conn-123', { connector: 'webdav' }).subscribe(() => {
                expect(analyticsService.trackConnectionDelete).toHaveBeenCalledWith(ConnectionTypeEnum.local, 'webdav');
                resolve();
            });
        }));

        it('should clear per-connection UI state on successful delete', () => new Promise<void>(resolve => {
            environment.target = 'web';
            backendConnectionService.deleteConnection.mockReturnValue(of('deleted'));

            service.deleteConnection('conn-123').subscribe(() => {
                expect(stateService.clearConnectionState).toHaveBeenCalledWith('conn-123');
                expect(bucketRegionCache.clearConnection).toHaveBeenCalledWith('conn-123');
                resolve();
            });
        }));

        it('should NOT clear state when delete fails', () => new Promise<void>(resolve => {
            environment.target = 'web';
            backendConnectionService.deleteConnection.mockReturnValue(throwError(() => new Error('fail')));

            service.deleteConnection('conn-123').subscribe({
                error: () => {
                    expect(stateService.clearConnectionState).not.toHaveBeenCalled();
                    expect(bucketRegionCache.clearConnection).not.toHaveBeenCalled();
                    resolve();
                }
            });
        }));
    });

    it('reads a device connection whichever connector owns it, without asking the account', async () => {
        const device = { connectionId: 'd', connector: 'azure', type: ConnectionTypeEnum.local } as any;
        localConnectionService.getConnections.mockReturnValue(of([device]));
        expect(await firstValueFrom(service.getDeviceConnection('d'))).toBe(device);
        expect(await firstValueFrom(service.getDeviceConnection('gone'))).toBeUndefined();
        expect(backendConnectionService.getConnections).not.toHaveBeenCalled();
    });

    describe('getConnections on a packaged client', () => {
        const device = { ...localConnection, connectionId: 'dev-1', connectionName: 'on this device' };
        const account = { ...cloudConnection, connectionId: 'acct-1', connectionName: 'in the account' };

        beforeEach(() => {
            environment.target = 'extension';
            localConnectionService.getConnections.mockReturnValue(of([device]));
        });

        it('lists the device connections and, signed in, the account ones after them', () => new Promise<void>(resolve => {
            accountReady$.next(true);
            backendConnectionService.getConnections.mockReturnValue(of([account]));

            service.getConnections(true).subscribe(connections => {
                expect(connections).toEqual([device, account]);
                expect(backendConnectionService.getConnections).toHaveBeenCalledWith(true);
                resolve();
            });
        }));

        it('does not ask the account at all when signed out', () => new Promise<void>(resolve => {
            service.getConnections().subscribe(connections => {
                expect(connections).toEqual([device]);
                expect(backendConnectionService.getConnections).not.toHaveBeenCalled();
                resolve();
            });
        }));

        it('does not ask the account for a signed-in user who has not accepted the terms', () => new Promise<void>(resolve => {
            authService.isUserLoggedIn.mockReturnValue(of(true));
            accountReady$.next(false);

            service.getConnections().subscribe(connections => {
                expect(connections).toEqual([device]);
                expect(backendConnectionService.getConnections).not.toHaveBeenCalled();
                resolve();
            });
        }));

        it('still lists the device connections when the account list fails', () => new Promise<void>(resolve => {
            accountReady$.next(true);
            backendConnectionService.getConnections.mockReturnValue(throwError(() => new Error('offline')));

            service.getConnections().subscribe(connections => {
                expect(connections).toEqual([device]);
                resolve();
            });
        }));

        // Callers cannot otherwise tell an account holding nothing from one we could not read.
        it('says the account half is missing rather than empty', () => new Promise<void>(resolve => {
            accountReady$.next(true);
            backendConnectionService.getConnections.mockReturnValue(throwError(() => new Error('offline')));

            service.listConnections().subscribe(listing => {
                expect(listing).toEqual({ connections: [device], accountFailed: true });
                resolve();
            });
        }));

        it('reports nothing missing when the account answered', () => new Promise<void>(resolve => {
            accountReady$.next(true);
            backendConnectionService.getConnections.mockReturnValue(of([account]));

            service.listConnections().subscribe(listing => {
                expect(listing).toEqual({ connections: [device, account], accountFailed: false });
                resolve();
            });
        }));

        // Signed out is an answer, not a failure.
        it('reports nothing missing when there is no account to ask', () => new Promise<void>(resolve => {
            service.listConnections().subscribe(listing => {
                expect(listing).toEqual({ connections: [device], accountFailed: false, accountNotAsked: true });
                resolve();
            });
        }));

        it('shows both rows when the two stores answer with the same id, rather than hiding one', () => new Promise<void>(resolve => {
            accountReady$.next(true);
            backendConnectionService.getConnections.mockReturnValue(of([{ ...account, connectionId: 'dev-1' }]));

            service.getConnections().subscribe(connections => {
                expect(connections.length).toBe(2);
                resolve();
            });
        }));
    });

    describe('This PC', () => {
        const device = { ...localConnection, connectionId: 'dev-1', connectionName: 'on this device' };

        beforeEach(() => {
            localConnectionService.getConnections.mockReturnValue(of([device]));
        });

        function localDisk(on: boolean): void {
            vi.spyOn(TestBed.inject(FeaturesService), 'isEnabled').mockImplementation(flag => on && flag === 'LOCAL_DISK');
        }

        it('is listed last on desktop with LOCAL_DISK on', async () => {
            environment.target = 'desktop';
            localDisk(true);

            const connections = await firstValueFrom(service.getConnections(true));

            expect(connections).toEqual([device, thisPcConnection()]);
            expect(isBuiltIn(connections[1])).toBe(true);
            expect(userConnections(connections)).toEqual([device]);
        });

        it('is not listed with the flag off', async () => {
            environment.target = 'desktop';
            localDisk(false);

            expect(await firstValueFrom(service.getConnections(true))).toEqual([device]);
        });

        it('is not listed where main serves no disk (macOS, Linux), whatever the flag says', async () => {
            environment.target = 'desktop';
            localDisk(true);
            (localDiskSeam as { available: boolean }).available = false;
            try {
                expect(await firstValueFrom(service.getConnections(true))).toEqual([device]);
            } finally {
                (localDiskSeam as { available: boolean }).available = true;
            }
        });

        it('is not listed outside the desktop app, whatever the flag says', async () => {
            environment.target = 'extension';
            localDisk(true);

            expect(await firstValueFrom(service.getConnections(true))).toEqual([device]);
        });

        it('cannot be deleted', async () => {
            await expect(firstValueFrom(service.deleteConnection(THIS_PC_ID))).rejects.toThrow('built in');
            expect(types.typeOf).not.toHaveBeenCalled();
            expect(localConnectionService.deleteConnection).not.toHaveBeenCalled();
        });
    });

    describe('getConnections on web', () => {
        it('asks the account straight away, with no sign-in check first', () => new Promise<void>(resolve => {
            environment.target = 'web';
            backendConnectionService.getConnections.mockReturnValue(of([cloudConnection]));

            service.getConnections().subscribe(connections => {
                expect(connections).toEqual([cloudConnection]);
                expect(authService.isUserLoggedIn).not.toHaveBeenCalled();
                expect(localConnectionService.getConnections).not.toHaveBeenCalled();
                resolve();
            });
        }));
    });

    describe('getConnection', () => {
        it('reads from this device for a connection it holds, even with the account signed in', () => new Promise<void>(resolve => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.local));
            localConnectionService.getConnection.mockReturnValue(of(localConnection));

            service.getConnection('dev-1').subscribe(connection => {
                expect(types.typeOf).toHaveBeenCalledWith('dev-1');
                expect(connection).toBe(localConnection);
                expect(backendConnectionService.getConnection).not.toHaveBeenCalled();
                resolve();
            });
        }));
    });

    describe('getBuckets', () => {
        it('asks the account for a connection this device has no record of, even on a packaged client', () => new Promise<void>(resolve => {
            environment.target = 'extension';
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.cloud));
            backendConnectionService.getConnection.mockReturnValue(of(cloudConnection));
            backendConnectionService.getBuckets.mockReturnValue(of(['photos']));

            service.getBuckets('acct-1').subscribe(buckets => {
                expect(buckets).toEqual(['photos']);
                expect(localConnectionService.getBuckets).not.toHaveBeenCalled();
                resolve();
            });
        }));
    });

    describe('createBucket', () => {
        it('creates through the account for an account connection, and counts it', () => new Promise<void>(resolve => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.cloud));
            backendConnectionService.createBucket.mockReturnValue(of({ name: 'fresh', cors: null }));

            service.createBucket('acct-1', { name: 'fresh', region: 'eu-west-1' }).subscribe(created => {
                expect(created.name).toBe('fresh');
                expect(backendConnectionService.createBucket).toHaveBeenCalledWith('acct-1', { name: 'fresh', region: 'eu-west-1' });
                expect(localConnectionService.createBucket).not.toHaveBeenCalled();
                expect(analyticsService.trackCreateBucket).toHaveBeenCalledWith(ConnectionTypeEnum.cloud);
                resolve();
            });
        }));

        it('creates on the device for a device connection', () => new Promise<void>(resolve => {
            environment.target = 'extension';
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.local));
            localConnectionService.createBucket.mockReturnValue(of({ name: 'fresh', region: 'us-east-1', cors: null }));

            service.createBucket('dev-1', { name: 'fresh' }).subscribe(() => {
                expect(localConnectionService.createBucket).toHaveBeenCalledWith('dev-1', { name: 'fresh' });
                expect(analyticsService.trackCreateBucket).toHaveBeenCalledWith(ConnectionTypeEnum.local);
                resolve();
            });
        }));

        it('reads no record first: each side refuses a scoped connection itself', () => new Promise<void>(resolve => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.cloud));
            backendConnectionService.createBucket.mockReturnValue(throwError(() => new Error('403 ScopedConnection')));

            service.createBucket('acct-1', { name: 'fresh' }).subscribe({
                error: () => {
                    expect(backendConnectionService.getConnection).not.toHaveBeenCalled();
                    expect(analyticsService.trackCreateBucket).not.toHaveBeenCalled();
                    resolve();
                },
            });
        }));
    });

    describe('setCorsForAllBuckets', () => {
        it('routes to the backend service and returns its outcomes when not extension', () => new Promise<void>(resolve => {
            const outcomes: CorsOutcome[] = [{ bucket: 'b1', status: 'CONFIGURED', error: null }];
            backendConnectionService.setCorsForAllBuckets.mockReturnValue(of(outcomes));

            service.setCorsForAllBuckets('conn-1').subscribe(result => {
                expect(backendConnectionService.setCorsForAllBuckets).toHaveBeenCalledWith('conn-1');
                expect(result).toEqual(outcomes);
                resolve();
            });
        }));

        it('tracks the CORS apply with the FAILED count', () => new Promise<void>(resolve => {
            backendConnectionService.setCorsForAllBuckets.mockReturnValue(of([
                { bucket: 'b1', status: 'CONFIGURED', error: null },
                { bucket: 'b2', status: 'FAILED', error: 'AccessDenied' },
            ] as CorsOutcome[]));

            service.setCorsForAllBuckets('conn-1').subscribe(() => {
                expect(analyticsService.trackCorsApply).toHaveBeenCalledWith(1);
                resolve();
            });
        }));

        it('tracks zero failures on an empty legacy body', () => new Promise<void>(resolve => {
            backendConnectionService.setCorsForAllBuckets.mockReturnValue(of(null as any));

            service.setCorsForAllBuckets('conn-1').subscribe(() => {
                expect(analyticsService.trackCorsApply).toHaveBeenCalledWith(0);
                resolve();
            });
        }));
    });
});
