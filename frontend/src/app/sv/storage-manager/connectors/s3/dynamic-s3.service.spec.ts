import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { of, firstValueFrom, throwError, lastValueFrom, Subject, toArray } from 'rxjs';
import { DynamicS3Service } from './dynamic-s3.service';
import { S3BackendService } from './backend/s3-backend.service';
import { S3LocalService } from './extension/s3-local.service';
import { S3LocalConnectionService } from './extension/s3-local-connection.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { ConnectionScope } from '../../common/connection-scope';
import { HostAccessService } from '../../service/host-access.service';
import { CrossConnectionCopyService } from './backend/cross-connection-copy.service';
import { map } from 'rxjs/operators';
import { ConnectionTypeResolver } from '../../service/connection-type-resolver';
import { MixedConnectionCopyService } from './mixed-connection-copy.service';
import { S3Object } from '../../service/dto/s3-object';
import { spyObj } from '../../../../../testing/spy-obj';

describe('DynamicS3Service', () => {
    let service: DynamicS3Service;
    let analyticsMock: MockedObject<AnalyticsService>;
    let s3BackendServiceMock: MockedObject<S3BackendService>;
    let s3LocalServiceMock: MockedObject<S3LocalService>;
    let s3LocalConnectionServiceMock: MockedObject<S3LocalConnectionService>;
    let hostAccessMock: MockedObject<HostAccessService>;
    let crossConnectionCopyMock: MockedObject<CrossConnectionCopyService>;
    let mixedCopyMock: MockedObject<MixedConnectionCopyService>;
    let typesMock: MockedObject<ConnectionTypeResolver>;

    const descriptor: ConnectionScope = {
        connectionId: 'conn-1',
        rootId: 'test-bucket',
    } as ConnectionScope;

    const localConnection: S3Connection = {
        connectionId: 'conn-1',
        connectionName: 'local',
        accessKey: 'key',
        secretKey: 'secret',
        serviceEndpoint: 'http://localhost',
        type: ConnectionTypeEnum.local,
    };

    beforeEach(() => {
        analyticsMock = spyObj<AnalyticsService>('AnalyticsService', ['trackPresignedLinkGenerated', 'trackPresignedLinkBatchGenerated']);
        s3BackendServiceMock = spyObj<S3BackendService>('S3BackendService', [
            'generatePresignedLink', 'listFilesWithCommonPrefixPaged', 'getObjectStream', 'copyObject', 'listUnfinishedUploads',
            'measureUnfinishedUpload', 'abortMultipartUpload', 'checkExposure', 'measureBucketChunk', 'readBucketMetrics', 'describeObject'
        ]);
        s3LocalServiceMock = spyObj<S3LocalService>('S3LocalService', [
            'generatePresignedLink', 'listFilesWithCommonPrefixPaged', 'getObjectStream', 'copyObject', 'listUnfinishedUploads',
            'measureUnfinishedUpload', 'abortMultipartUpload', 'checkExposure', 'measureBucketChunk', 'readBucketMetrics', 'describeObject'
        ]);
        crossConnectionCopyMock = spyObj<CrossConnectionCopyService>('CrossConnectionCopyService', ['copy']);
        mixedCopyMock = spyObj<MixedConnectionCopyService>('MixedConnectionCopyService', ['copy']);
        typesMock = spyObj<ConnectionTypeResolver>('ConnectionTypeResolver', ['typeOf']);
        // Mirrors the real resolver, so tests that only stub getConnection keep their meaning.
        typesMock.typeOf.mockImplementation(() => s3LocalConnectionServiceMock.getConnection('').pipe(map((held: any) => held ? ConnectionTypeEnum.local : ConnectionTypeEnum.cloud)));
        s3LocalConnectionServiceMock = spyObj<S3LocalConnectionService>('S3LocalConnectionService', ['getConnection', 'holdsConnection']);
        s3LocalConnectionServiceMock.holdsConnection.mockReturnValue(of(false));
        hostAccessMock = spyObj<HostAccessService>('HostAccessService', ['recoverMissingGrant']);
        // Pass-through so existing tests are unaffected by the new dep
        hostAccessMock.recoverMissingGrant.mockImplementation((conn: any, op: () => any) => op());

        TestBed.configureTestingModule({
            providers: [
                DynamicS3Service,
                { provide: S3BackendService, useValue: s3BackendServiceMock },
                { provide: S3LocalService, useValue: s3LocalServiceMock },
                { provide: S3LocalConnectionService, useValue: s3LocalConnectionServiceMock },
                { provide: AnalyticsService, useValue: analyticsMock },
                { provide: HostAccessService, useValue: hostAccessMock },
                { provide: CrossConnectionCopyService, useValue: crossConnectionCopyMock },
                { provide: MixedConnectionCopyService, useValue: mixedCopyMock },
                { provide: ConnectionTypeResolver, useValue: typesMock },
            ],
        });

        service = TestBed.inject(DynamicS3Service);
    });

    describe('generatePresignedLinksBatch', () => {
        it('returns one BatchPresignResult per key, in input order', async () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(localConnection));
            s3LocalConnectionServiceMock.holdsConnection.mockReturnValue(of(true));
            s3LocalServiceMock.generatePresignedLink.mockImplementation((_d: any, k: string) => of({ presignedLink: `https://example/${k}` }));

            const results = await firstValueFrom(service.generatePresignedLinksBatch(descriptor, ['a.txt', 'b.txt', 'c.txt'], 3600).pipe(toArray()));

            expect(results.map(r => r.key)).toEqual(['a.txt', 'b.txt', 'c.txt']);
            expect(results.every(r => r.presignedLink && !r.error)).toBe(true);
        });

        it('records error per failing item, others succeed', async () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(localConnection));
            s3LocalConnectionServiceMock.holdsConnection.mockReturnValue(of(true));
            s3LocalServiceMock.generatePresignedLink.mockImplementation((_d: any, k: string) => k === 'bad.bin' ? throwError(() => new Error('AccessDenied')) : of({ presignedLink: `https://example/${k}` }));

            const results = await firstValueFrom(service.generatePresignedLinksBatch(descriptor, ['ok.txt', 'bad.bin'], 3600).pipe(toArray()));

            expect(results.find(r => r.key === 'ok.txt')!.presignedLink).toBe('https://example/ok.txt');
            expect(results.find(r => r.key === 'bad.bin')!.error).toContain('AccessDenied');
        });

        it('signs one key at a time, never starting the next before the last answers', () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(localConnection));
            s3LocalConnectionServiceMock.holdsConnection.mockReturnValue(of(true));
            const pending: Subject<{
                presignedLink: string;
            }>[] = [];
            s3LocalServiceMock.generatePresignedLink.mockImplementation(() => {
                const answer = new Subject<{
                    presignedLink: string;
                }>();
                pending.push(answer);
                return answer;
            });
            const seen: string[] = [];
            const run = service.generatePresignedLinksBatch(descriptor, ['a', 'b', 'c'], 3600).subscribe(r => seen.push(r.key));

            expect(pending.length).toBe(1);
            pending[0].next({ presignedLink: 'https://example/a' });
            pending[0].complete();
            expect(pending.length).toBe(2);
            expect(seen).toEqual(['a']);
            run.unsubscribe();
            expect(pending.length).toBe(2);
        });

        it('fires presigned_link_batch_generated once with count and connection_type', async () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(localConnection));
            s3LocalConnectionServiceMock.holdsConnection.mockReturnValue(of(true));
            s3LocalServiceMock.generatePresignedLink.mockImplementation((_d: any, k: string) => of({ presignedLink: `https://example/${k}` }));

            await lastValueFrom(service.generatePresignedLinksBatch(descriptor, ['a', 'b', 'c'], 3600).pipe(toArray()));

            expect(analyticsMock.trackPresignedLinkBatchGenerated).toHaveBeenCalledTimes(1);

            expect(analyticsMock.trackPresignedLinkBatchGenerated).toHaveBeenCalledWith(3, ConnectionTypeEnum.local);
        });
    });

    describe('generatePresignedLink', () => {
        it('fires presigned_link_generated with connection_type="local" when connection is local', async () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(localConnection));
            s3LocalConnectionServiceMock.holdsConnection.mockReturnValue(of(true));
            s3LocalServiceMock.generatePresignedLink.mockReturnValue(of({ presignedLink: 'https://example/url' }));

            await firstValueFrom(service.generatePresignedLink(descriptor, 'k', 3600));

            expect(s3LocalConnectionServiceMock.getConnection).toHaveBeenCalledWith('conn-1');
            expect(analyticsMock.trackPresignedLinkGenerated).toHaveBeenCalledTimes(1);
            expect(analyticsMock.trackPresignedLinkGenerated).toHaveBeenCalledWith(ConnectionTypeEnum.local);
        });

        it('fires presigned_link_generated with connection_type="cloud" when connection is backend', async () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(null));
            s3BackendServiceMock.generatePresignedLink.mockReturnValue(of({ presignedLink: 'https://example/url' }));

            await firstValueFrom(service.generatePresignedLink(descriptor, 'k', 3600));

            expect(s3LocalConnectionServiceMock.getConnection).toHaveBeenCalledWith('conn-1');
            expect(analyticsMock.trackPresignedLinkGenerated).toHaveBeenCalledTimes(1);
            expect(analyticsMock.trackPresignedLinkGenerated).toHaveBeenCalledWith(ConnectionTypeEnum.cloud);
        });
    });

    describe('paged listing and stream dispatch', () => {
        it('routes paged listing to the local service for a local connection', () => new Promise<void>(resolve => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(localConnection));
            s3LocalConnectionServiceMock.holdsConnection.mockReturnValue(of(true));
            s3LocalServiceMock.listFilesWithCommonPrefixPaged.mockReturnValue(of({ files: [], nextContinuationToken: 't' }));

            service.listFilesWithCommonPrefixPaged(descriptor, 'p', 'start').subscribe(page => {
                expect(s3LocalServiceMock.listFilesWithCommonPrefixPaged)
                    .toHaveBeenCalledWith(descriptor, 'p', 'start');
                expect(s3BackendServiceMock.listFilesWithCommonPrefixPaged).not.toHaveBeenCalled();
                expect(page.nextContinuationToken).toBe('t');
                resolve();
            });
        }));

        it('routes paged listing to the backend when there is no local record', () => new Promise<void>(resolve => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(null));
            s3BackendServiceMock.listFilesWithCommonPrefixPaged.mockReturnValue(of({ files: [] }));

            service.listFilesWithCommonPrefixPaged(descriptor, 'p').subscribe(() => {
                expect(s3BackendServiceMock.listFilesWithCommonPrefixPaged).toHaveBeenCalled();
                expect(s3LocalServiceMock.listFilesWithCommonPrefixPaged).not.toHaveBeenCalled();
                resolve();
            });
        }));

        it('routes getObjectStream to the local service for a local connection', () => new Promise<void>(resolve => {
            const stream = {} as ReadableStream;
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(localConnection));
            s3LocalConnectionServiceMock.holdsConnection.mockReturnValue(of(true));
            s3LocalServiceMock.getObjectStream.mockReturnValue(of(stream));

            service.getObjectStream(descriptor, 'k').subscribe(result => {
                expect(result).toBe(stream);
                resolve();
            });
        }));

        it('routes getObjectStream to the backend when there is no local record, without swallowing a backend error', () => new Promise<void>(resolve => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(null));
            const failure = new Error('the backend refused');
            s3BackendServiceMock.getObjectStream.mockReturnValue(throwError(() => failure));

            service.getObjectStream(descriptor, 'k').subscribe({
                next: () => expect.fail('expected an error, got an emission'),
                error: (err) => {
                    expect(err).toBe(failure);
                    expect(s3BackendServiceMock.getObjectStream).toHaveBeenCalledWith(descriptor, 'k');
                    expect(s3LocalServiceMock.getObjectStream).not.toHaveBeenCalled();
                    resolve();
                },
            });
        }));
    });
    describe('describeObject', () => {
        it('asks the local service for a connection with a local record', async () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(localConnection));
            s3LocalConnectionServiceMock.holdsConnection.mockReturnValue(of(true));
            s3LocalServiceMock.describeObject.mockReturnValue(of({ bucket: 'test-bucket', key: 'k', size: 1 } as S3Object));

            expect((await firstValueFrom(service.describeObject(descriptor, 'k'))).key).toBe('k');
            expect(s3LocalServiceMock.describeObject).toHaveBeenCalledWith(descriptor, 'k');
            expect(s3BackendServiceMock.describeObject).not.toHaveBeenCalled();
        });

        it('asks the backend for a connection without one', async () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(null));
            s3BackendServiceMock.describeObject.mockReturnValue(of(undefined));

            expect(await firstValueFrom(service.describeObject(descriptor, 'k'))).toBeUndefined();
            expect(s3BackendServiceMock.describeObject).toHaveBeenCalledWith(descriptor, 'k');
            expect(s3LocalServiceMock.describeObject).not.toHaveBeenCalled();
        });
    });

    describe('copyObject', () => {
        const otherDescriptor = { connectionId: 'conn-2', rootId: 'other-bucket' } as ConnectionScope;
        const sourceObject = { bucket: 'test-bucket', key: 'a/x.txt', size: 5, lastModified: '' };

        beforeEach(() => { s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(null)); });

        it('relays a copy whose destination is another connection', async () => {
            crossConnectionCopyMock.copy.mockReturnValue(of({ moved: false } as any));

            await firstValueFrom(service.copyObject(descriptor, sourceObject, 'other-bucket', 'b/x.txt', false, otherDescriptor));

            expect(crossConnectionCopyMock.copy).toHaveBeenCalledWith(descriptor, sourceObject, otherDescriptor, 'b/x.txt', false, undefined);
            expect(s3BackendServiceMock.copyObject).not.toHaveBeenCalled();
        });

        // Every path that moves the bytes through the browser can report them, and each one
        // was reached by a different branch of the dispatcher.
        it('hands the byte reporter to every copy that streams through the browser', async () => {
            const onProgress = () => { };
            crossConnectionCopyMock.copy.mockReturnValue(of({ moved: false } as any));
            mixedCopyMock.copy.mockReturnValue(of({ moved: false } as any));
            s3LocalServiceMock.copyObject.mockReturnValue(of({ moved: false } as any));

            await firstValueFrom(service.copyObject(descriptor, sourceObject, 'other-bucket', 'b/x.txt', false, otherDescriptor, onProgress));
            expect(vi.mocked(crossConnectionCopyMock.copy).mock.lastCall[5]).toBe(onProgress);

            typesMock.typeOf.mockImplementation((id: string) => of(id === 'conn-1' ? ConnectionTypeEnum.local : ConnectionTypeEnum.cloud));
            await firstValueFrom(service.copyObject(descriptor, sourceObject, 'other-bucket', 'b/x.txt', false, otherDescriptor, onProgress));
            expect(vi.mocked(mixedCopyMock.copy).mock.lastCall[7]).toBe(onProgress);

            typesMock.typeOf.mockReturnValue(of(ConnectionTypeEnum.local));
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of({ id: 'conn-1' } as any));
            await firstValueFrom(service.copyObject(descriptor, sourceObject, 'other-bucket', 'b/x.txt', false, otherDescriptor, onProgress));
            expect(vi.mocked(s3LocalServiceMock.copyObject).mock.lastCall[6]).toBe(onProgress);
        });

        // Each side can only see its own world, so a crossing has to be recognised before the
        // dispatcher picks a branch for the source.
        it('hands a device source with an account destination to the mixed relay', async () => {
            typesMock.typeOf.mockImplementation((id: string) => of(id === 'conn-1' ? ConnectionTypeEnum.local : ConnectionTypeEnum.cloud));
            mixedCopyMock.copy.mockReturnValue(of({ moved: false } as any));

            await firstValueFrom(service.copyObject(descriptor, sourceObject, 'other-bucket', 'b/x.txt', false, otherDescriptor));

            expect(mixedCopyMock.copy).toHaveBeenCalledWith(descriptor, ConnectionTypeEnum.local, sourceObject, otherDescriptor, ConnectionTypeEnum.cloud, 'b/x.txt', false, undefined);
            expect(crossConnectionCopyMock.copy).not.toHaveBeenCalled();
        });

        it('hands an account source with a device destination to the mixed relay', async () => {
            typesMock.typeOf.mockImplementation((id: string) => of(id === 'conn-1' ? ConnectionTypeEnum.cloud : ConnectionTypeEnum.local));
            mixedCopyMock.copy.mockReturnValue(of({ moved: false } as any));

            await firstValueFrom(service.copyObject(descriptor, sourceObject, 'other-bucket', 'b/x.txt', false, otherDescriptor));

            expect(mixedCopyMock.copy).toHaveBeenCalled();
            expect(crossConnectionCopyMock.copy).not.toHaveBeenCalled();
        });

        // handleConnection was the only thing wrapping a device leg in grant recovery, and the
        // crossing no longer goes through it.
        it('still recovers a missing host grant for the device end', async () => {
            // The account end has no record, so asking for it would find nothing and the grant
            // would never be requested.
            typesMock.typeOf.mockImplementation((id: string) => of(id === 'conn-2' ? ConnectionTypeEnum.local : ConnectionTypeEnum.cloud));
            s3LocalConnectionServiceMock.getConnection.mockImplementation((id: string) => of(id === 'conn-2' ? { connectionId: 'conn-2' } as any : null));
            mixedCopyMock.copy.mockReturnValue(of({ moved: false } as any));

            await firstValueFrom(service.copyObject(descriptor, sourceObject, 'other-bucket', 'b/x.txt', false, otherDescriptor));

            expect(hostAccessMock.recoverMissingGrant).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'conn-2' }), expect.any(Function));
        });

        it('leaves two device connections to the streaming copy they already use', async () => {
            typesMock.typeOf.mockReturnValue(of(ConnectionTypeEnum.local));
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of({ connectionId: 'conn-1' } as any));
            s3LocalServiceMock.copyObject.mockReturnValue(of({ moved: false } as any));

            await firstValueFrom(service.copyObject(descriptor, sourceObject, 'other-bucket', 'b/x.txt', false, otherDescriptor));

            expect(s3LocalServiceMock.copyObject).toHaveBeenCalled();
            expect(mixedCopyMock.copy).not.toHaveBeenCalled();
        });

        it('leaves a same-connection copy to the backend', async () => {
            s3BackendServiceMock.copyObject.mockReturnValue(of({ moved: false } as any));

            await firstValueFrom(service.copyObject(descriptor, sourceObject, 'test-bucket', 'b/x.txt', false, descriptor));

            expect(s3BackendServiceMock.copyObject).toHaveBeenCalled();
            expect(crossConnectionCopyMock.copy).not.toHaveBeenCalled();
        });
    });

    describe('unfinished uploads', () => {
        const upload = { bucket: 'test-bucket', key: 'a.bin', uploadId: 'u1', initiated: '2026-09-01T00:00:00Z' };

        it('lists, measures and aborts through the SDK for a connection this device holds', async () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(localConnection));
            s3LocalServiceMock.listUnfinishedUploads.mockReturnValue(of([upload]));
            s3LocalServiceMock.measureUnfinishedUpload.mockReturnValue(of({ partCount: 1, bytes: 8 }));
            s3LocalServiceMock.abortMultipartUpload.mockReturnValue(of(undefined));

            expect(await firstValueFrom(service.listUnfinishedUploads(descriptor))).toEqual([upload]);
            expect(await firstValueFrom(service.measureUnfinishedUpload(descriptor, 'a.bin', 'u1'))).toEqual({ partCount: 1, bytes: 8 });
            await firstValueFrom(service.abortMultipartUpload(descriptor, 'a.bin', 'u1'), { defaultValue: undefined });

            expect(s3LocalServiceMock.listUnfinishedUploads).toHaveBeenCalledWith(descriptor);
            expect(s3LocalServiceMock.measureUnfinishedUpload).toHaveBeenCalledWith(descriptor, 'a.bin', 'u1');
            expect(s3LocalServiceMock.abortMultipartUpload).toHaveBeenCalledWith(descriptor, 'a.bin', 'u1');
            expect(s3BackendServiceMock.listUnfinishedUploads).not.toHaveBeenCalled();
            expect(s3BackendServiceMock.measureUnfinishedUpload).not.toHaveBeenCalled();
            expect(s3BackendServiceMock.abortMultipartUpload).not.toHaveBeenCalled();
        });

        it('goes to the backend for a cloud connection', async () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(null));
            s3BackendServiceMock.listUnfinishedUploads.mockReturnValue(of([upload]));
            s3BackendServiceMock.measureUnfinishedUpload.mockReturnValue(of({ partCount: 2, bytes: 16 }));
            s3BackendServiceMock.abortMultipartUpload.mockReturnValue(of(undefined));

            expect(await firstValueFrom(service.listUnfinishedUploads(descriptor))).toEqual([upload]);
            expect(await firstValueFrom(service.measureUnfinishedUpload(descriptor, 'a.bin', 'u1'))).toEqual({ partCount: 2, bytes: 16 });
            await firstValueFrom(service.abortMultipartUpload(descriptor, 'a.bin', 'u1'), { defaultValue: undefined });

            expect(s3BackendServiceMock.listUnfinishedUploads).toHaveBeenCalledWith(descriptor);
            expect(s3BackendServiceMock.measureUnfinishedUpload).toHaveBeenCalledWith(descriptor, 'a.bin', 'u1');
            expect(s3BackendServiceMock.abortMultipartUpload).toHaveBeenCalledWith(descriptor, 'a.bin', 'u1');
            expect(s3LocalServiceMock.listUnfinishedUploads).not.toHaveBeenCalled();
            expect(s3LocalServiceMock.measureUnfinishedUpload).not.toHaveBeenCalled();
            expect(s3LocalServiceMock.abortMultipartUpload).not.toHaveBeenCalled();
        });
    });

    describe('checkExposure', () => {
        const exposure = {
            bucket: 'test-bucket', listing: 'unknown' as const, objects: 'unknown' as const, checkedAt: 'now',
        };

        it('dispatches through the SDK for a connection this device holds', async () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(localConnection));
            s3LocalServiceMock.checkExposure.mockReturnValue(of(exposure));

            expect(await firstValueFrom(service.checkExposure(descriptor))).toEqual(exposure);

            expect(s3LocalServiceMock.checkExposure).toHaveBeenCalledWith(descriptor);
            expect(s3BackendServiceMock.checkExposure).not.toHaveBeenCalled();
        });

        it('goes to the backend for a cloud connection', async () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(null));
            s3BackendServiceMock.checkExposure.mockReturnValue(of(exposure));

            expect(await firstValueFrom(service.checkExposure(descriptor))).toEqual(exposure);

            expect(s3BackendServiceMock.checkExposure).toHaveBeenCalledWith(descriptor);
            expect(s3LocalServiceMock.checkExposure).not.toHaveBeenCalled();
        });
    });

    describe('measureBucketChunk', () => {
        const chunk = { bucket: 'test-bucket', bytes: 10, objects: 1 };

        it('dispatches through the SDK for a connection this device holds', async () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(localConnection));
            s3LocalServiceMock.measureBucketChunk.mockReturnValue(of(chunk));

            expect(await firstValueFrom(service.measureBucketChunk(descriptor))).toEqual(chunk);

            expect(s3LocalServiceMock.measureBucketChunk).toHaveBeenCalledWith(descriptor, undefined);
            expect(s3BackendServiceMock.measureBucketChunk).not.toHaveBeenCalled();
        });

        it('goes to the backend for a cloud connection, passing resumeFrom through', async () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(null));
            s3BackendServiceMock.measureBucketChunk.mockReturnValue(of(chunk));

            expect(await firstValueFrom(service.measureBucketChunk(descriptor, 't1'))).toEqual(chunk);

            expect(s3BackendServiceMock.measureBucketChunk).toHaveBeenCalledWith(descriptor, 't1');
            expect(s3LocalServiceMock.measureBucketChunk).not.toHaveBeenCalled();
        });
    });

    describe('readBucketMetrics', () => {
        const metrics = { bucket: 'test-bucket', bytes: 999, objects: 7, reportedAt: 'now' };

        it('dispatches through the SDK for a connection this device holds', async () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(localConnection));
            s3LocalServiceMock.readBucketMetrics.mockReturnValue(of(metrics));

            expect(await firstValueFrom(service.readBucketMetrics(descriptor))).toEqual(metrics);

            expect(s3LocalServiceMock.readBucketMetrics).toHaveBeenCalledWith(descriptor);
            expect(s3BackendServiceMock.readBucketMetrics).not.toHaveBeenCalled();
        });

        it('goes to the backend for a cloud connection', async () => {
            s3LocalConnectionServiceMock.getConnection.mockReturnValue(of(null));
            s3BackendServiceMock.readBucketMetrics.mockReturnValue(of(metrics));

            expect(await firstValueFrom(service.readBucketMetrics(descriptor))).toEqual(metrics);

            expect(s3BackendServiceMock.readBucketMetrics).toHaveBeenCalledWith(descriptor);
            expect(s3LocalServiceMock.readBucketMetrics).not.toHaveBeenCalled();
        });
    });
});

describe('DynamicS3Service.handleConnection wiring', () => {
    let s3Local: MockedObject<S3LocalService>;
    let s3Backend: MockedObject<S3BackendService>;
    let connSvc: MockedObject<S3LocalConnectionService>;
    let analytics: MockedObject<AnalyticsService>;
    let hostAccess: MockedObject<HostAccessService>;
    let svc: DynamicS3Service;

    beforeEach(() => {
        s3Local = spyObj<S3LocalService>('S3LocalService', ['listFilesAndSubfolders']);
        s3Backend = spyObj<S3BackendService>('S3BackendService', ['listFilesAndSubfolders']);
        connSvc = spyObj<S3LocalConnectionService>('S3LocalConnectionService', ['getConnection', 'holdsConnection']);
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackPresignedLinkGenerated', 'trackPresignedLinkBatchGenerated']);
        hostAccess = spyObj<HostAccessService>('HostAccessService', ['recoverMissingGrant']);
        // Pass-through: recoverMissingGrant invokes the factory and returns it
        hostAccess.recoverMissingGrant.mockImplementation((conn: any, op: () => any) => op());

        svc = new DynamicS3Service(
            s3Local,
            s3Backend,
            connSvc,
            analytics,
            hostAccess,
            spyObj<CrossConnectionCopyService>('CrossConnectionCopyService', ['copy']),
            spyObj<MixedConnectionCopyService>('MixedConnectionCopyService', ['copy']),
            new ConnectionTypeResolver(connSvc)
        );
    });

    it('routes a web/cloud connection (no local record) to the backend, NOT through recoverMissingGrant', async () => {
        connSvc.getConnection.mockReturnValue(of(null)); // no local record → cloud
        connSvc.holdsConnection.mockReturnValue(of(false));
        s3Backend.listFilesAndSubfolders.mockReturnValue(of([]));
        const desc: any = { connectionId: 'cid', rootId: 'b' };
        await firstValueFrom(svc.listFilesAndSubfolders(desc, '/'));
        expect(s3Backend.listFilesAndSubfolders).toHaveBeenCalled();
        expect(hostAccess.recoverMissingGrant).not.toHaveBeenCalled();
    });

    it('routes an extension connection (local record present) through recoverMissingGrant with the local factory', async () => {
        const c: any = { connectionName: 'c', serviceEndpoint: 'https://e' };
        connSvc.getConnection.mockReturnValue(of(c));
        connSvc.holdsConnection.mockReturnValue(of(true));
        s3Local.listFilesAndSubfolders.mockReturnValue(of([]));
        const desc: any = { connectionId: 'cid', rootId: 'b' };
        await firstValueFrom(svc.listFilesAndSubfolders(desc, '/'));
        expect(hostAccess.recoverMissingGrant).toHaveBeenCalledTimes(1);
        expect(vi.mocked(hostAccess.recoverMissingGrant).mock.lastCall[0]).toBe(c);
        expect(s3Local.listFilesAndSubfolders).toHaveBeenCalled();
    });

    it('propagates rejection from recoverMissingGrant to the caller', async () => {
        const c: any = { connectionName: 'c', serviceEndpoint: 'https://e' };
        connSvc.getConnection.mockReturnValue(of(c));
        connSvc.holdsConnection.mockReturnValue(of(true));
        hostAccess.recoverMissingGrant.mockReturnValue(throwError(() => new Error('user denied')));
        const desc: any = { connectionId: 'cid', rootId: 'b' };
        await expect(firstValueFrom(svc.listFilesAndSubfolders(desc, '/'))).rejects.toThrowError('user denied');
    });
});
