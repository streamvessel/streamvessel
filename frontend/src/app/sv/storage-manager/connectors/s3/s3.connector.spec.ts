import { effectiveCapabilities } from '../capabilities';
import type { MockedObject } from 'vitest';
import { environment } from '../../../../../environments/environment';
import { MULTIPART_THRESHOLD_BYTES, SMALL_FILE_UPLOAD_CONCURRENCY } from '../../service/multipart-plan';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { NgZone } from '@angular/core';
import { concat, defer, delay, from, Observable, of, throwError } from 'rxjs';
import { UploadOutcome } from '../upload-progress';
import { S3Connector } from './s3.connector';
import { DynamicS3Service } from './dynamic-s3.service';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { FileUploadService } from './file-upload.service';
import { CrossConnectionCopyService } from './backend/cross-connection-copy.service';
import { ListPage } from '../../service/dto/list-page';
import { ConnectionTypeResolver } from '../../service/connection-type-resolver';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { UploadingFile } from '../../service/dto/uploading-file';
import { firstValueFrom, lastValueFrom } from 'rxjs';
import { ByteSpan, RangeNotHonoured } from '../../service/dto/byte-span';
import { bytesOf, gzipNamed, zstdStored, makeTar, makeZip } from '../../common/archive/testing/archive-fixtures';
import { ExplorerItem } from '../../common/explorer-item';
import { writableInto } from '../capabilities';
import { spyObj } from '../../../../../testing/spy-obj';
import { MultipartPipelineService } from './multipart-pipeline.service';
import { PresignedMultipartTransport } from './backend/presigned-multipart-transport';
import { MultipartTransferRequest } from '../../service/dto/multipart';

describe('S3Connector', () => {
    let connector: S3Connector;
    let s3: MockedObject<DynamicS3Service>;
    let uploads: MockedObject<FileUploadService>;
    let types: MockedObject<ConnectionTypeResolver>;
    let copies: MockedObject<CrossConnectionCopyService>;
    let connections: MockedObject<DynamicS3ConnectionService>;
    let pipeline: MockedObject<MultipartPipelineService>;
    let presigned: MockedObject<PresignedMultipartTransport>;

    const scope = { connectionId: 'c', rootId: 'b' };
    const pageA = { files: [{ bucket: 'b', key: 'a.txt', size: 1, lastModified: 'x' }] } as ListPage;
    const pageB = { files: [{ bucket: 'b', key: 'b.txt', size: 1, lastModified: 'x' }] } as ListPage;

    beforeEach(() => {
        s3 = spyObj<DynamicS3Service>('DynamicS3Service', [
            'listFilesWithCommonPrefixPaged', 'deleteObjectsWithPrefix', 'listFilesAndSubfolders', 'listUnfinishedUploads',
            'measureUnfinishedUpload', 'abortMultipartUpload', 'checkExposure', 'getObjectRange', 'getObjectStream', 'getObjectFile',
            'deleteObject', 'getViewLink', 'getTabLink', 'getSaveLink', 'getInternalPresignedLink', 'copyObject', 'describeObject', 'listFolderPage',
            'uploadPartsOnDevice', 'undelete',
        ]);
        pipeline = spyObj<MultipartPipelineService>('MultipartPipelineService', ['run']);
        presigned = spyObj<PresignedMultipartTransport>('PresignedMultipartTransport', ['singlePutAllowed']);
        uploads = spyObj<FileUploadService>('FileUploadService', [
            'uploadViaLocalS3Client', 'uploadFileViaPresignedLink', 'uploadsQueued', 'releaseBatchClient', 'releaseAllClients',
            'releaseUploadLinks', 'releaseAllUploadLinks', 'clearMultipartBlocked'
        ]);
        types = spyObj<ConnectionTypeResolver>('ConnectionTypeResolver', ['typeOf']);
        connections = spyObj<DynamicS3ConnectionService>('c', ['getBuckets', 'getConnection']);
        copies = spyObj<CrossConnectionCopyService>('CrossConnectionCopyService', ['copiesQueued', 'releaseBatch', 'releaseAll']);
        TestBed.configureTestingModule({
            providers: [
                S3Connector,
                { provide: DynamicS3Service, useValue: s3 },
                { provide: ConnectionTypeResolver, useValue: types },
                { provide: DynamicS3ConnectionService, useValue: connections },
                { provide: FileUploadService, useValue: uploads },
                { provide: CrossConnectionCopyService, useValue: copies },
                { provide: MultipartPipelineService, useValue: pipeline },
                { provide: PresignedMultipartTransport, useValue: presigned },
            ],
        });
        connector = TestBed.inject(S3Connector);
    });

    describe('whether two connections reach one bucket', () => {
        const other = { connectionId: 'c2', rootId: 'b' };
        const at = (serviceEndpoint: string) => of({ serviceEndpoint } as S3Connection);
        const ask = (b = other) => firstValueFrom(connector.sameBucket(scope, b));

        it('says yes for one server and one bucket name', async () => {
            connections.getConnection.mockReturnValueOnce(at('minio.example:9000')).mockReturnValueOnce(at('https://MinIO.example:9000'));
            expect(await ask()).toBe(true);
        });

        it('says no for another server', async () => {
            connections.getConnection.mockReturnValueOnce(at('minio.example')).mockReturnValueOnce(at('minio.other'));
            expect(await ask()).toBe(false);
        });

        for (const spelled of [' ', 's3-accelerate.amazonaws.com', 's3.amazonaws.com', 'https://s3.eu-west-1.amazonaws.com', 's3.dualstack.eu-west-1.amazonaws.com']) {
            it(`says yes for AWS left blank and ${spelled}, whose bucket names are one namespace`, async () => {
                connections.getConnection.mockReturnValueOnce(at('')).mockReturnValueOnce(at(spelled));
                expect(await ask()).toBe(true);
            });
        }

        it('says no for AWS and its GovCloud, which name buckets apart', async () => {
            connections.getConnection.mockReturnValueOnce(at('')).mockReturnValueOnce(at('s3.us-gov-west-1.amazonaws.com'));
            expect(await ask()).toBe(false);
        });

        it('says no for AWS and another server', async () => {
            connections.getConnection.mockReturnValueOnce(at('')).mockReturnValueOnce(at('minio.example'));
            expect(await ask()).toBe(false);
        });

        // A server of the user's own on an EC2 or load balancer host is under amazonaws.com too.
        for (const [one, two] of [['', 'http://ec2-1-2-3-4.compute-1.amazonaws.com:9000'],
            ['http://ec2-1-2-3-4.compute-1.amazonaws.com:9000', 'http://minio-1.eu-west-1.elb.amazonaws.com']]) {
            it(`says no for ${one || 'AWS left blank'} and ${two}, a server hosted on AWS`, async () => {
                connections.getConnection.mockReturnValueOnce(at(one)).mockReturnValueOnce(at(two));
                expect(await ask()).toBe(false);
            });
        }

        it('says no for another bucket, without asking for the connections', async () => {
            expect(await ask({ connectionId: 'c2', rootId: 'b2' })).toBe(false);
            expect(connections.getConnection).not.toHaveBeenCalled();
        });

        it('says no where a connection cannot be read', async () => {
            connections.getConnection.mockReturnValueOnce(at('minio.example')).mockReturnValueOnce(throwError(() => new Error('403')));
            expect(await ask()).toBe(false);
        });
    });

    // The copy queue and the relay ask from outside the zone, and nothing on either end needs it:
    // the interceptors enter it for a 401's sign-in.
    describe('copy and read from outside the zone', () => {
        const device = { connectionId: 'dev', rootId: 'b' };
        const account = { connectionId: 'acc', rootId: 'b' };
        const source = { key: 'a.txt', bucket: 'b', size: 1, lastModified: 'x' };
        let zone: NgZone;
        let started: boolean | null;
        let delivered: boolean | null;

        beforeEach(() => {
            zone = TestBed.inject(NgZone);
            started = null;
            delivered = null;
            types.typeOf.mockImplementation(id => of(id === 'dev' ? ConnectionTypeEnum.local : ConnectionTypeEnum.cloud));
            const answer = <T>(value: T) => defer(() => {
                started = NgZone.isInAngularZone();
                return of(value);
            });
            s3.copyObject.mockReturnValue(answer({ sourceObject: source, destinationObject: source, moved: false }) as any);
            s3.getObjectStream.mockReturnValue(answer(new Blob(['x']).stream()) as any);
        });

        const fromOutside = (work: () => Observable<unknown>) => zone.runOutsideAngular(() => work().subscribe(() => delivered = NgZone.isInAngularZone()));

        it('leaves a copy where it was asked, between device ends or with an account end', () => {
            fromOutside(() => connector.copy(device, source, 'b', 'c.txt', false, device));
            expect(started, 'device').toBe(false);
            expect(delivered, 'device').toBe(false);

            fromOutside(() => connector.copy(device, source, 'b', 'c.txt', false, account));
            expect(started, 'account').toBe(false);
            expect(delivered, 'account').toBe(false);
        });

        it('reads a device object and an account object where it was asked', () => {
            fromOutside(() => connector.downloadStream(device, 'a.txt'));
            expect(started, 'device').toBe(false);
            expect(delivered, 'device').toBe(false);

            fromOutside(() => connector.downloadStream(account, 'a.txt'));
            expect(started, 'account').toBe(false);
            expect(delivered, 'account').toBe(false);
        });
    });

    describe('a copy written in parts', () => {
        const request = {
            scope: { connectionId: 'other', rootId: 'x' }, key: 'in/big.bin', size: 3 * MULTIPART_THRESHOLD_BYTES,
            partSize: 16 * 1024 * 1024, concurrency: 2, body: () => of(new Blob(['x'])),
        } as MultipartTransferRequest;
        const written = { bucket: 'b', key: 'in/big.bin', size: request.size, lastModified: '' };

        it('signs the parts in this page, with the device connection\'s own keys', async () => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.local));
            s3.uploadPartsOnDevice.mockReturnValue(of(written));

            expect(await firstValueFrom(connector.uploadParts(scope, request))).toEqual(written);

            expect(s3.uploadPartsOnDevice).toHaveBeenCalledWith({ ...request, scope });
            expect(pipeline.run).not.toHaveBeenCalled();
        });

        it('sends an account connection\'s parts to the links the server signs', async () => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.cloud));
            pipeline.run.mockReturnValue(of(written));

            expect(await firstValueFrom(connector.uploadParts(scope, request))).toEqual(written);

            expect(pipeline.run).toHaveBeenCalledWith({ ...request, scope }, presigned);
            expect(s3.uploadPartsOnDevice).not.toHaveBeenCalled();
        });

        it('writes nothing into an archive', async () => {
            const failure = await firstValueFrom(connector.uploadParts(scope, { ...request, key: 'a.zip!/x' })).catch(e => e);

            expect(failure.message).toMatch(/inside an archive/);
            expect(types.typeOf).not.toHaveBeenCalled();
        });
    });

    describe('upload', () => {
        const file = { storageDescriptor: scope } as UploadingFile;

        it('runs files that go up in one request several at a time, and a larger one alone', () => {
            const sized = (size: number) => ({ fileHandle: { file: { size } } }) as UploadingFile;

            expect(connector.uploadConcurrency(scope, sized(MULTIPART_THRESHOLD_BYTES)))
                .toBe(SMALL_FILE_UPLOAD_CONCURRENCY);
            expect(connector.uploadConcurrency(scope, sized(MULTIPART_THRESHOLD_BYTES + 1))).toBe(1);
        });

        it('moves the bytes with the SDK for a connection this device holds', () => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.local));
            uploads.uploadViaLocalS3Client.mockReturnValue(of());

            connector.upload(scope, file).subscribe();

            expect(types.typeOf).toHaveBeenCalledWith('c');
            expect(uploads.uploadViaLocalS3Client).toHaveBeenCalledWith(file, undefined);
            expect(uploads.uploadFileViaPresignedLink).not.toHaveBeenCalled();
        });

        it('moves the bytes over a presigned link for an account connection', () => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.cloud));
            uploads.uploadFileViaPresignedLink.mockReturnValue(of());

            connector.upload(scope, file).subscribe();

            expect(uploads.uploadFileViaPresignedLink).toHaveBeenCalledWith(file, undefined);
            expect(uploads.uploadViaLocalS3Client).not.toHaveBeenCalled();
        });

        // The upload queue asks from outside the zone; the interceptors enter it for a 401.
        it('leaves an account upload in the zone it was asked from', () => {
            const zone = TestBed.inject(NgZone);
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.cloud));
            let startedInZone: boolean | null = null;
            uploads.uploadFileViaPresignedLink.mockReturnValue(defer(() => {
                startedInZone = NgZone.isInAngularZone();
                return of({ status: 'completed', uploadingFile: file } as UploadOutcome);
            }));
            let deliveredInZone: boolean | null = null;

            zone.runOutsideAngular(() => connector.upload(scope, file)
                .subscribe(() => deliveredInZone = NgZone.isInAngularZone()));

            expect(startedInZone).toBe(false);
            expect(deliveredInZone).toBe(false);
        });

        it('leaves a device write in the zone it was asked from', () => {
            const zone = TestBed.inject(NgZone);
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.local));
            let startedInZone: boolean | null = null;
            uploads.uploadViaLocalS3Client.mockReturnValue(defer(() => {
                startedInZone = NgZone.isInAngularZone();
                return of({ status: 'completed', uploadingFile: file } as UploadOutcome);
            }));

            zone.runOutsideAngular(() => connector.upload(scope, file).subscribe());

            expect(startedInZone).toBe(false);
        });
    });

    // Pages are timer-spaced: a synchronous multi-page mock catches take(1) but not a
    // switchMap that cancels page k when k+1 arrives.
    it('listPaged emits every page and completes', fakeAsync(() => {
        s3.listFilesWithCommonPrefixPaged.mockReturnValue(concat(of(pageA), of(pageB).pipe(delay(10))));
        const seen: ListPage[] = [];
        let completed = false;

        connector.listPaged(scope, 'p/').subscribe({
            next: p => seen.push(p),
            complete: () => completed = true,
        });
        tick(20);

        expect(seen.length).toBe(2);
        expect(completed).toBe(true);
    }));

    // Nothing else covers the memo: delete the clearMultipartBlocked call and the
    // executor specs stay green, because they only assert releaseAll was reached.
    it('releaseAll drops the cached clients, the unused upload links and the blocked-multipart memo', () => {
        connector.releaseAll();

        expect(uploads.releaseAllClients).toHaveBeenCalled();
        expect(uploads.releaseAllUploadLinks).toHaveBeenCalled();
        expect(uploads.clearMultipartBlocked).toHaveBeenCalled();
        expect(copies.releaseAll).toHaveBeenCalled();
    });

    it('releaseBatch releases only that batch', () => {
        connector.releaseBatch('batch-7');

        expect(uploads.releaseBatchClient).toHaveBeenCalledTimes(1);

        expect(uploads.releaseBatchClient).toHaveBeenCalledWith('batch-7');
        expect(uploads.releaseUploadLinks).toHaveBeenCalledTimes(1);
        expect(uploads.releaseUploadLinks).toHaveBeenCalledWith('batch-7');
        expect(copies.releaseBatch).toHaveBeenCalledTimes(1);
        expect(copies.releaseBatch).toHaveBeenCalledWith('batch-7');
    });

    it('hands a copy between two connections to the relay, which signs its links in batches', () => {
        const objects = [{ sourceKey: 'a.txt', key: 'copy/a.txt' }];
        const other = { connectionId: 'd', rootId: 'e' };

        connector.copiesQueued(scope, scope, 'batch-7', objects);
        expect(copies.copiesQueued).not.toHaveBeenCalled();

        connector.copiesQueued(scope, other, 'batch-7', objects);
        expect(copies.copiesQueued).toHaveBeenCalledTimes(1);
        expect(copies.copiesQueued).toHaveBeenCalledWith(scope, other, 'batch-7', objects);
    });

    it('hands queued uploads to the upload service, which signs their links in batches', () => {
        const files = [{ key: 'a.txt' }, { key: 'b.txt' }] as any;

        connector.uploadsQueued({ connectionId: 'c', rootId: 'b' } as any, files);

        expect(uploads.uploadsQueued).toHaveBeenCalledTimes(1);

        expect(uploads.uploadsQueued).toHaveBeenCalledWith(files);
    });

    it('queues nothing in the packaged apps, whose device connections never sign a link', () => {
        const target = environment.target;
        environment.target = 'extension';
        try {
            connector.uploadsQueued({ connectionId: 'c', rootId: 'b' } as any, [{ key: 'a.txt' }] as any);
        }
        finally {
            environment.target = target;
        }

        expect(uploads.uploadsQueued).not.toHaveBeenCalled();
    });

    it('deletePrefix hands the page counter to the S3 service', () => {
        s3.deleteObjectsWithPrefix.mockReturnValue(of({ deleted: 3, errors: [] }));
        const onDeleted = () => undefined;

        connector.deletePrefix(scope, 'team/docs/out/', onDeleted).subscribe();

        expect(s3.deleteObjectsWithPrefix).toHaveBeenCalledTimes(1);

        expect(s3.deleteObjectsWithPrefix).toHaveBeenCalledWith(scope, 'team/docs/out/', onDeleted, undefined);
    });

    it('deletePrefix deletes a folder id without its slash as the folder, on every target', () => {
        s3.deleteObjectsWithPrefix.mockReturnValue(of({ deleted: 0, errors: [] }));

        connector.deletePrefix(scope, 'team/docs').subscribe();

        expect(vi.mocked(s3.deleteObjectsWithPrefix).mock.lastCall[1]).toBe('team/docs/');
    });

    // Its caller raises a toast from next:, so extra emissions are extra toasts.
    it('deletePrefix emits exactly once', () => {
        s3.deleteObjectsWithPrefix.mockReturnValue(of({ deleted: 3, errors: [] }));
        let count = 0;

        connector.deletePrefix(scope, 'team/docs/out/').subscribe(() => count++);

        expect(count).toBe(1);
    });

    it('declares what S3 can do, and withholds what it cannot', () => {
        const caps = connector.capabilities();

        expect(caps.view).toBe(true);
        expect(caps.download).toBe(true);
        expect(caps.properties).toBe(true);
        expect(caps.share).toBe('presigned');
        expect(caps.search).toBe('client-walk');
        expect(caps.rename).toBe(true);
        expect(caps.trash).toBe(false);
        expect(caps.export).toBe(false);
        expect(caps.addRoot, 'a bucket is a root it can create').toBe(true);
    });

    it('has no per-item variation', () => {
        const item = { id: 'a/x.txt', parentId: 'a/', displayPath: 'a/x.txt',
            name: 'x.txt', isFolder: false, extension: 'txt' };

        // A live row has nothing to undelete: only a deleted one (Show deleted) keeps Restore.
        expect(connector.itemCapabilities(item)).toEqual({ restore: false });
    });

    it('offers no Restore on an entry inside an archive', () => {
        const entry = { id: 'a/b.zip!/x.txt', parentId: 'a/b.zip!/', displayPath: 'a/b.zip!/x.txt', name: 'x.txt', isFolder: false, extension: 'txt' };
        expect(effectiveCapabilities(connector.capabilities(), connector.itemCapabilities(entry)).restore).toBe(false);
    });

    it('lets a deleted row only be restored or have its history opened', () => {
        const file = { id: 'a/x.txt', parentId: 'a/', displayPath: 'a/x.txt', name: 'x.txt', isFolder: false, extension: 'txt', deleted: true as const };
        const caps = effectiveCapabilities(connector.capabilities(), connector.itemCapabilities(file));
        expect(caps).toEqual(expect.objectContaining({
            restore: true, history: true, view: false, download: false, rename: false, copy: false, move: false,
            delete: false, share: 'none', properties: false,
        }));
        expect(connector.itemCapabilities(file).write).toBe(false);
        // A folder is a prefix, with no history of its own, but brings back what was deleted in it.
        const folder = { ...file, id: 'a/old/', name: 'old', isFolder: true, extension: '' };
        expect(connector.itemCapabilities(folder)).toEqual(expect.objectContaining({ restore: true, history: false }));
    });

    describe('restore of a deleted folder', () => {
        it('adds up every page and succeeds when a file came back', async () => {
            s3.undelete.mockImplementation((_scope, request) => of('keyMarker' in request && request.keyMarker
                ? { restored: [], nothingToRestore: ['old/b.txt'], notDeleted: [] }
                : { restored: ['old/a.txt'], nothingToRestore: [], notDeleted: [], nextKeyMarker: 'old/a.txt' }));
            await expect(firstValueFrom(connector.restore(scope, 'old/'))).resolves.toEqual({ restored: 1, nothingToRestore: 1 });
            expect(s3.undelete).toHaveBeenCalledTimes(2);
        });

        it('says which files the server left because their newest version is archived', async () => {
            s3.undelete.mockReturnValue(of({ restored: ['old/a.txt'], nothingToRestore: [], notDeleted: [], archived: ['old/b.txt', 'old/c.txt'] }));
            await expect(firstValueFrom(connector.restore(scope, 'old/'))).rejects.toThrow('2 files stay deleted');
            await expect(firstValueFrom(connector.restore(scope, 'old/b.txt'))).rejects.toThrow('Archive tier');
        });

        it('fails when no file in it had an earlier version to bring back', async () => {
            s3.undelete.mockReturnValue(of({ restored: [], nothingToRestore: ['old/a.txt'], notDeleted: [] }));
            await expect(firstValueFrom(connector.restore(scope, 'old/'))).rejects.toThrow('No file in this folder has an earlier version');
        });
    });

    it('listItems maps a listing into ExplorerItems', () => {
        const sd = { connectionId: 'c1', rootId: 'b1' };
        s3.listFilesAndSubfolders.mockReturnValue(of([
            { bucket: 'b1', key: 'docs/', size: 0, lastModified: 'x' },
            { bucket: 'b1', key: 'docs/a.txt', size: 3, lastModified: 'x' },
        ] as any));

        let rows: any[] = [];
        connector.listItems(sd, 'docs/').subscribe(r => rows = r.rows);

        expect(rows.map(r => r.name)).toEqual(['a.txt']);
        expect(rows[0].id).toBe('docs/a.txt');
        expect(rows[0].parentId).toBe('docs/');
    });

    // The marker row is dropped from `rows`, so this is the only place its level survives —
    // and it is what lets the pane gate on the folder it is showing.
    it('listItems reports the listed folder own level off its marker row', () => {
        const sd = { connectionId: 'c1', rootId: 'b1' };
        s3.listFilesAndSubfolders.mockReturnValue(of([
            { bucket: 'b1', key: 'docs/', size: 0, lastModified: 'x', permission: 'READ' },
            { bucket: 'b1', key: 'docs/a.txt', size: 3, lastModified: 'x', permission: 'FULL' },
        ] as any));

        let listing: any;
        connector.listItems(sd, 'docs/').subscribe(l => listing = l);

        expect(listing.folderPermission).toBe('READ');
        expect(listing.rows.map((r: any) => r.name)).toEqual(['a.txt']);
    });

    // Still reachable at a bucket root: an implicit folder (one that exists only because
    // keys sit under it) has no marker of its own to carry a self-row.
    it('listItems leaves the folder unanswered when the listing carries no self-row', () => {
        const sd = { connectionId: 'c1', rootId: 'b1' };
        s3.listFilesAndSubfolders.mockReturnValue(of([
            { bucket: 'b1', key: 'docs/', size: 0, lastModified: 'x', permission: 'READ' },
        ] as any));

        let listing: any;
        connector.listItems(sd, '').subscribe(l => listing = l);

        expect(listing.folderPermission).toBeUndefined();
    });

    // The backend supplies a row for the listed prefix itself, so a bucket root now
    // answers too — its key is the empty string.
    it('listItems reads a bucket root off the row for the listed prefix', () => {
        const sd = { connectionId: 'c1', rootId: 'b1' };
        s3.listFilesAndSubfolders.mockReturnValue(of([
            { bucket: 'b1', key: '', permission: 'READ' },
            { bucket: 'b1', key: 'docs/', size: 0, lastModified: 'x', permission: 'READ' },
        ] as any));

        let listing: any;
        connector.listItems(sd, '').subscribe(l => listing = l);

        expect(listing.folderPermission).toBe('READ');
        expect(listing.rows.map((r: any) => r.name)).toEqual(['docs']);
    });

    // of(pageA, pageB) is the extension listing shape: one array per S3 page. listItems
    // drains them itself, because collapseListingPages is typed for S3Object and cannot
    // be piped onto items downstream.
    it('listItems keeps every page of a paginated listing', () => {
        const sd = { connectionId: 'c1', rootId: 'b1' };
        s3.listFilesAndSubfolders.mockReturnValue(of([{ bucket: 'b1', key: 'alpha.txt', size: 1, lastModified: 'x' }], [{ bucket: 'b1', key: 'beta.txt', size: 1, lastModified: 'x' }]) as any);

        let rows: any[] = [];
        connector.listItems(sd, '').subscribe(r => rows = r.rows);

        expect(rows.map(r => r.name)).toEqual(['alpha.txt', 'beta.txt']);
    });

    // The chain the folder tree walks. S3 derives it from the key, so no request is made.
    it('ancestors walks up from the scope root without listing', () => {
        const sd = { connectionId: 'c1', rootId: 'b1', rootPrefix: 'team/' };

        let chain: any[] = [];
        connector.ancestors(sd, 'team/a/b/').subscribe(c => chain = c);

        expect(chain.map(i => i.id)).toEqual(['team/', 'team/a/', 'team/a/b/']);
        expect(chain.map(i => i.name)).toEqual(['team', 'a', 'b']);
        expect(s3.listFilesAndSubfolders).not.toHaveBeenCalled();
    });

    it('ancestors on an unscoped connection starts at the bucket root', () => {
        const sd = { connectionId: 'c1', rootId: 'b1' };

        let chain: any[] = [];
        connector.ancestors(sd, 'docs/').subscribe(c => chain = c);

        expect(chain.map(i => i.id)).toEqual(['', 'docs/']);
    });

    // Guard, not a change: breadcrumb ancestors are derived from key syntax with no
    // listing row behind them, so they must stay absent rather than inventing a level.
    it('leaves breadcrumb ancestors without a permission — they have no listing row', () => {
        let chain: any[] = [];
        connector.ancestors(scope, 'a/b/').subscribe(c => chain = c);

        expect(chain.every(item => item.permission === undefined)).toBe(true);
    });

    describe('unfinished uploads', () => {
        it('forwards the three operations to the dispatcher', () => {
            s3.listUnfinishedUploads.mockReturnValue(of([]));
            s3.measureUnfinishedUpload.mockReturnValue(of({ partCount: 0, bytes: 0 }));
            s3.abortMultipartUpload.mockReturnValue(of(undefined));

            connector.listUnfinishedUploads(scope).subscribe();
            connector.measureUnfinishedUpload(scope, 'k', 'u').subscribe();
            connector.abortMultipartUpload(scope, 'k', 'u').subscribe();

            expect(s3.listUnfinishedUploads).toHaveBeenCalledWith(scope);
            expect(s3.measureUnfinishedUpload).toHaveBeenCalledWith(scope, 'k', 'u');
            expect(s3.abortMultipartUpload).toHaveBeenCalledWith(scope, 'k', 'u');
        });
    });

    it('forwards checkExposure to the dispatcher', () => {
        const exposure = { bucket: 'b', listing: 'unknown', objects: 'unknown', checkedAt: 'now' } as any;
        s3.checkExposure.mockReturnValue(of(exposure));

        let result: unknown;
        connector.checkExposure(scope).subscribe(r => result = r);

        expect(s3.checkExposure).toHaveBeenCalledWith(scope);
        expect(result).toBe(exposure);
    });

    describe('viewing without reading the whole object', () => {
        const streamOf = (text: string) => {
            const state = { cancelled: false };
            const bytes = new TextEncoder().encode(text);
            let sent = false;
            // Never ends after its one chunk, as a large body would not have yet.
            const stream = new ReadableStream<Uint8Array>({
                pull: controller => {
                    if (sent) {
                        return new Promise<void>(() => { });
                    }
                    sent = true;
                    controller.enqueue(bytes);
                    return undefined;
                },
                cancel: () => { state.cancelled = true; },
            });
            return { stream, state };
        };

        it('hands a media viewer the presigned view link, not an object URL', async () => {
            s3.getViewLink.mockReturnValue(of('https://b.example/clip.mp4?X-Amz-Signature=abc'));

            expect(await firstValueFrom(connector.streamingUrl(scope, 'clip.mp4')))
                .toBe('https://b.example/clip.mp4?X-Amz-Signature=abc');
            expect(s3.getInternalPresignedLink).not.toHaveBeenCalled();
            expect(s3.getObjectStream).not.toHaveBeenCalled();
        });

        it('has no link for an entry inside an archive, which is extracted here', async () => {
            expect(await firstValueFrom(connector.streamingUrl(scope, 'a.zip!/clip.mp4'))).toBeUndefined();
            expect(s3.getViewLink).not.toHaveBeenCalled();
        });

        it('hands Open in new tab the tab link, and none inside an archive', async () => {
            s3.getTabLink.mockReturnValue(of('https://b.example/a.png?response-content-disposition=inline'));

            expect(await firstValueFrom(connector.tabUrl(scope, 'a.png')))
                .toBe('https://b.example/a.png?response-content-disposition=inline');
            expect(await firstValueFrom(connector.tabUrl(scope, 'a.zip!/a.png'))).toBeUndefined();
            expect(s3.getTabLink).toHaveBeenCalledTimes(1);
        });

        it('hands a download the save link, and none inside an archive', async () => {
            s3.getSaveLink.mockReturnValue(of('https://b.example/a.png?response-content-disposition=attachment'));

            expect(await firstValueFrom(connector.saveUrl(scope, 'a.png'))).toContain('attachment');
            expect(await firstValueFrom(connector.saveUrl(scope, 'a.zip!/a.png'))).toBeUndefined();
            expect(s3.getSaveLink).toHaveBeenCalledTimes(1);
        });

        it('reads the head of an object with a range, and only the head', async () => {
            s3.getObjectRange.mockReturnValue(of(streamOf('0123456789').stream));

            const head = await firstValueFrom(connector.readHead(scope, 'big.log', 4));

            expect(s3.getObjectRange).toHaveBeenCalledWith(scope, 'big.log', { start: 0, end: 4 });
            expect(await head.text()).toBe('0123');
            expect(s3.getObjectStream).not.toHaveBeenCalled();
        });

        // The browser fails a ranged read of an object stored with Content-Encoding: gzip outright.
        it('falls back to a plain read when the ranged one fails', async () => {
            s3.getObjectRange.mockReturnValue(throwError(() => new TypeError('Failed to fetch')));
            s3.getObjectStream.mockReturnValue(of(streamOf('0123456789').stream));

            const head = await firstValueFrom(connector.readHead(scope, 'big.log', 4));

            expect(await head.text()).toBe('0123');
        });

        it('reports the plain read\'s failure when both fail', async () => {
            s3.getObjectRange.mockReturnValue(throwError(() => new TypeError('Failed to fetch')));
            s3.getObjectStream.mockReturnValue(throwError(() => new Error('The object could not be read (403)')));

            await expect(firstValueFrom(connector.readHead(scope, 'big.log', 4))).rejects.toThrowError('The object could not be read (403)');
        });

        it('cuts off the whole body of a server that ignores the range', async () => {
            s3.getObjectRange.mockReturnValue(throwError(() => new RangeNotHonoured()));
            const whole = streamOf('0123456789');
            s3.getObjectStream.mockReturnValue(of(whole.stream));

            const head = await firstValueFrom(connector.readHead(scope, 'big.log', 4));

            expect(await head.text()).toBe('0123');
            expect(whole.state.cancelled, 'the rest is never read').toBe(true);
        });
    });

    // Show deleted dims a folder that holds no current file: it is missing from the current listing.
    describe('Show deleted folders', () => {
        const folder = (key: string) => ({ bucket: 'b', key, size: 0, lastModified: 'x' });
        const history = { files: [folder('docs/'), folder('old/'), folder('zz/'), { ...folder('gone.txt'), deleted: true }] } as ListPage;

        it('marks the folders the current listing lacks, from one listing rather than one lookup each', async () => {
            s3.listFolderPage.mockImplementation((_s, _p, options) => of(options?.foldersOnly
                ? { files: [folder('docs/'), folder('zz/')] } as ListPage
                : history));

            const page = await firstValueFrom(connector.listItemsPage(scope, '', { includeDeleted: true }));

            expect(page.rows.filter(row => row.deleted).map(row => row.name)).toEqual(['old', 'gone.txt']);
            expect(s3.describeObject).not.toHaveBeenCalled();
            expect(s3.listFolderPage.mock.calls.filter(([, , options]) => options?.foldersOnly)).toHaveLength(1);
        });

        it('reads the current folders only as far as the page needs, and leaves folders past them plain', async () => {
            s3.listFolderPage.mockImplementation((_s, _p, options) => {
                if (!options?.foldersOnly) { return of(history); }
                // Every current page ends before the page's last folder, so reading stops at the cap.
                return of({ files: [folder(`a${options.token ?? 0}/`)], nextContinuationToken: `${Number(options.token ?? 0) + 1}` } as ListPage);
            });

            const page = await firstValueFrom(connector.listItemsPage(scope, '', { includeDeleted: true }));

            expect(s3.listFolderPage.mock.calls.filter(([, , options]) => options?.foldersOnly)).toHaveLength(5);
            expect(page.rows.filter(row => row.deleted).map(row => row.name)).toEqual(['gone.txt']);
        });

        it('keeps folders plain past the last current folder read, when the pages read last hold no folders', async () => {
            s3.listFolderPage.mockImplementation((_s, _p, options) => {
                if (!options?.foldersOnly) { return of(history); }
                // A folder full of files sorting before its sub-folders: pages with a token and no folders.
                const token = Number(options.token ?? 0);
                return of({ files: token === 0 ? [folder('a/')] : [], nextContinuationToken: `${token + 1}` } as ListPage);
            });

            const page = await firstValueFrom(connector.listItemsPage(scope, '', { includeDeleted: true }));

            expect(page.rows.filter(row => row.deleted).map(row => row.name)).toEqual(['gone.txt']);
        });

        it('marks no folder when the pages read hold no current folder and do not reach the end', async () => {
            s3.listFolderPage.mockImplementation((_s, _p, options) => of(options?.foldersOnly
                ? { files: [], nextContinuationToken: 'more' } as ListPage
                : history));

            const page = await firstValueFrom(connector.listItemsPage(scope, '', { includeDeleted: true }));

            expect(page.rows.filter(row => row.isFolder && row.deleted)).toEqual([]);
        });

        it('leaves every folder plain when the current listing fails', async () => {
            s3.listFolderPage.mockImplementation((_s, _p, options) => options?.foldersOnly
                ? throwError(() => new Error('denied'))
                : of(history));

            const page = await firstValueFrom(connector.listItemsPage(scope, '', { includeDeleted: true }));

            expect(page.rows.filter(row => row.isFolder && row.deleted)).toEqual([]);
        });
    });

    // One lookup, mapped as the folder's page would map it: what a link in a viewed file opens from.
    describe('item', () => {
        const scoped = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' };

        it('answers the row a page of the parent would hold, level included', async () => {
            const object = { bucket: 'b', key: 'team/docs/a.md', size: 12, lastModified: 'x', permission: 'READ' } as any;
            s3.describeObject.mockReturnValue(of(object));
            s3.listFolderPage.mockReturnValue(of({ files: [object] }));

            const item = await firstValueFrom(connector.item(scoped, 'team/docs/a.md'));

            expect(s3.describeObject).toHaveBeenCalledWith(scoped, 'team/docs/a.md');
            expect(item).toEqual((await firstValueFrom(connector.listItemsPage(scoped, 'team/docs/'))).rows[0]);
            expect([item.size, item.permission, item.parentId, item.displayPath]).toEqual([12, 'READ', 'team/docs/', 'docs/a.md']);
        });

        it('answers a folder named without its slash as a folder row', async () => {
            s3.describeObject.mockReturnValue(of({ bucket: 'b', key: 'team/docs/guide/', size: 0, permission: 'FULL' } as any));

            const item = await firstValueFrom(connector.item(scoped, 'team/docs/guide'));

            expect(s3.describeObject).toHaveBeenCalledWith(scoped, 'team/docs/guide');
            expect([item.id, item.isFolder, item.name, item.permission]).toEqual(['team/docs/guide/', true, 'guide', 'FULL']);
        });

        it('answers undefined where storage has nothing there', async () => {
            s3.describeObject.mockReturnValue(of(undefined));
            expect(await firstValueFrom(connector.item(scoped, 'team/docs/missing.md'))).toBeUndefined();
        });

        // A bucket can hold the object `docs` and objects under `docs/` at once.
        it('asks for a slashed id as the folder alone, keeping its slash', async () => {
            s3.describeObject.mockImplementation((_s, key: string) => of(key.endsWith('/')
                ? { bucket: 'b', key: 'team/docs/', size: 0, permission: 'FULL' }
                : { bucket: 'b', key: 'team/docs', size: 7, permission: 'FULL' }) as any);

            const folder = await firstValueFrom(connector.item(scoped, 'team/docs/'));
            expect(s3.describeObject).toHaveBeenCalledWith(scoped, 'team/docs/');
            expect([folder.id, folder.isFolder, folder.name, folder.parentId]).toEqual(['team/docs/', true, 'docs', 'team/']);

            const file = await firstValueFrom(connector.item(scoped, 'team/docs'));
            expect(s3.describeObject).toHaveBeenCalledWith(scoped, 'team/docs');
            expect([file.id, file.isFolder, file.size]).toEqual(['team/docs', false, 7]);
        });
    });

    describe('inside an archive', () => {
        const scoped = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' };
        let reads: (ByteSpan | 'whole')[];

        beforeEach(async () => {
            const zip = await makeZip([
                { name: 'docs/readme.txt', content: 'hello from the zip', deflate: true },
                { name: 'top.txt', content: 'top' },
            ]);
            reads = [];
            const serve = bytesOf(zip, reads);
            s3.getObjectRange.mockImplementation((_scope, _key, span) => from(serve(span)));
        });

        function row(id: string, isFolder = false): ExplorerItem {
            const name = id.replace(/\/$/, '').split('/').pop()!;
            return { id, parentId: '', name, displayPath: id, isFolder, extension: '' };
        }

        it('opens an archive file as the folder of its contents, and nothing else', () => {
            expect(connector.openAsFolder(row('team/a.zip'))).toBe('team/a.zip!/');
            expect(connector.openAsFolder(row('team/a.tar.gz'))).toBe('team/a.tar.gz!/');
            expect(connector.openAsFolder(row('team/a.log.gz')), 'viewed as its one file').toBeUndefined();
            expect(connector.openAsFolder(row('team/a.tar.zst'))).toBe('team/a.tar.zst!/');
            expect(connector.openAsFolder(row('team/a.json.zst')), 'viewed as its one file').toBeUndefined();
            expect(connector.openAsFolder(row('team/a.txt'))).toBeUndefined();
            expect(connector.openAsFolder(row('team/a.zip/', true))).toBeUndefined();
            expect(connector.openAsFolder(row('team/a.zip!/inner.zip'))).toBeUndefined();
        });

        it('lists a folder of the archive as browse-only rows', async () => {
            const listing = await firstValueFrom(connector.listItems(scoped, 'team/a.zip!/'));
            expect(listing.folderPermission).toBe('READ');
            expect(listing.rows.map(r => [r.id, r.name, r.isFolder, r.parentId, r.permission])).toEqual([
                ['team/a.zip!/docs/', 'docs', true, 'team/a.zip!/', 'READ'],
                ['team/a.zip!/top.txt', 'top.txt', false, 'team/a.zip!/', 'READ'],
            ]);
            expect(s3.getObjectRange).toHaveBeenCalledWith(scoped, 'team/a.zip', expect.anything());
            expect(s3.listFilesAndSubfolders).not.toHaveBeenCalled();
        });

        it('lists a nested folder from the same read of the archive', async () => {
            await firstValueFrom(connector.listItems(scoped, 'team/a.zip!/'));
            const listing = await firstValueFrom(connector.listItems(scoped, 'team/a.zip!/docs/'));
            expect(listing.rows.map(r => r.displayPath)).toEqual(['a.zip!/docs/readme.txt']);
            expect(reads.length).toBe(1);
        });

        it('describes an entry from the archive\'s index, stamped as its folder\'s listing stamps it', async () => {
            const listed = (await firstValueFrom(connector.listItems(scoped, 'team/a.zip!/docs/'))).rows[0];
            const item = await firstValueFrom(connector.item(scoped, 'team/a.zip!/docs/readme.txt'));
            expect(item).toEqual(listed);
            expect(s3.describeObject).not.toHaveBeenCalled();
        });

        it('describes a folder of the archive named without its slash, and nothing for a missing entry', async () => {
            const folder = await firstValueFrom(connector.item(scoped, 'team/a.zip!/docs'));
            expect([folder.id, folder.isFolder, folder.permission]).toEqual(['team/a.zip!/docs/', true, 'READ']);
            // The time archiveItem reads goes no further: a folder row carries none
            // (ExplorerItem's contract), so it matches the listing's row exactly.
            expect(folder).toEqual((await firstValueFrom(connector.listItems(scoped, 'team/a.zip!/'))).rows[0]);
            expect(await firstValueFrom(connector.item(scoped, 'team/a.zip!/nope.txt'))).toBeUndefined();
        });

        it('answers nothing for a file of the archive asked for with a slash', async () => {
            expect(await firstValueFrom(connector.item(scoped, 'team/a.zip!/top.txt/'))).toBeUndefined();
            const folder = await firstValueFrom(connector.item(scoped, 'team/a.zip!/docs/'));
            expect([folder.id, folder.isFolder]).toEqual(['team/a.zip!/docs/', true]);
        });

        it('answers nothing for the archive root without reading the archive', async () => {
            expect(await firstValueFrom(connector.item(scoped, 'team/a.zip!/'))).toBeUndefined();
            expect(reads.length).toBe(0);
            expect(s3.describeObject).not.toHaveBeenCalled();
        });

        it('names the archive without its separator in the ancestor chain', async () => {
            const chain = await firstValueFrom(connector.ancestors(scoped, 'team/a.zip!/docs/'));
            expect(chain.map(c => [c.id, c.name])).toEqual([
                ['team/', 'team'], ['team/a.zip!/', 'a.zip'], ['team/a.zip!/docs/', 'docs'],
            ]);
        });

        it('reads an entry\'s text out of the archive', async () => {
            const file = await firstValueFrom(connector.readFile(scoped, 'team/a.zip!/docs/readme.txt'));
            expect(new TextDecoder().decode(file.bytes)).toBe('hello from the zip');
            expect(file.etag).toBeUndefined();
            expect(s3.getObjectFile).not.toHaveBeenCalled();
        });

        it('reads the head of an entry out of the archive', async () => {
            const head = await firstValueFrom(connector.readHead(scoped, 'team/a.zip!/docs/readme.txt', 5));
            expect(await head.text()).toBe('hello');
        });

        it('withdraws every action that would change the archive', () => {
            const caps = connector.itemCapabilities(row('team/a.zip!/top.txt'));
            expect(caps).toEqual(expect.objectContaining({
                editText: false, rename: false, copy: false, move: false, delete: false, properties: false,
                share: false, write: false,
            }));
            // The archive's root and its folders are places nothing can be written into.
            expect(writableInto(connector.itemCapabilities(row('team/a.zip!/', true)))).toBe(false);
            expect(writableInto(connector.itemCapabilities(row('team/a.zip!/docs/', true)))).toBe(false);
            expect(connector.itemCapabilities(row('team/a.zip'))).toEqual({ restore: false });
        });

        it('stops the reads it started when unsubscribed before the listing lands', async () => {
            let cancelled = false;
            // A tar is listed from a plain GET of the whole object.
            s3.getObjectStream.mockReturnValue(of(new ReadableStream<Uint8Array>({
                cancel: () => { cancelled = true; },
            })));
            const subscription = connector.listItems(scoped, 'team/b.tar!/').subscribe();
            await new Promise(resolve => setTimeout(resolve));
            subscription.unsubscribe();
            await new Promise(resolve => setTimeout(resolve));
            expect(cancelled).toBe(true);
        });

        describe('View on a lone .gz', () => {
            const text = 'line of an exported log\n'.repeat(50);

            beforeEach(async () => {
                // The header names the file differently from the archive: View asks by the archive's
                // name before anything has read the header, and must still get the one file.
                const gz = await gzipNamed(new TextEncoder().encode(text), 'batch-0001.log');
                s3.getObjectStream.mockImplementation(() => from(bytesOf(gz)('whole')));
                s3.getObjectRange.mockImplementation((_scope, _key, span) => from(bytesOf(gz)(span)));
            });

            it('shows the file the .gz holds, named after it, and offers no editing', () => {
                const log = row('team/20261019/eec8b05f.log.gz');

                expect(connector.viewAs(log)).toEqual({ id: 'team/20261019/eec8b05f.log.gz!/eec8b05f.log', extension: 'log' });
                expect(connector.itemCapabilities(log)).toEqual({ editText: false, restore: false });
                expect(connector.viewAs(row('team/a.tar.gz'))).toBeUndefined();
                expect(connector.viewAs(row('team/a.log'))).toBeUndefined();
                expect(connector.viewAs(row('team/a.zip!/inner.gz'))).toBeUndefined();
            });

            it('reads that file decompressed', async () => {
                const { id } = connector.viewAs(row('team/20261019/eec8b05f.log.gz'))!;

                const file = await firstValueFrom(connector.readFile(scoped, id));
                expect(new TextDecoder().decode(file.bytes)).toBe(text);
            });
        });

        // Datadog's default log archive, and what `zstd` writes: View shows the file it holds.
        describe('View on a lone .zst', () => {
            const text = '{"status":"info","message":"order placed"}\n'.repeat(50);

            beforeEach(() => {
                const zst = zstdStored(new TextEncoder().encode(text));
                s3.getObjectStream.mockImplementation(() => from(bytesOf(zst)('whole')));
            });

            it('shows the file the .zst holds, named after it, offers no editing, and reads it decompressed', async () => {
                const archive = row('dd/dt=20261210/hour=14/archive_143201.1234.x.json.zst');

                const view = connector.viewAs(archive)!;
                expect(view).toEqual({ id: `${archive.id}!/archive_143201.1234.x.json`, extension: 'json' });
                expect(connector.itemCapabilities(archive)).toEqual({ editText: false, restore: false });
                expect(connector.viewAs(row('team/a.tar.zst'))).toBeUndefined();

                const file = await firstValueFrom(connector.readFile(scoped, view.id));
                expect(new TextDecoder().decode(file.bytes)).toBe(text);
            });
        });

        // Two views listing one tar share one build; the first leaving must not fail the second.
        it('keeps a listing going when another caller abandons the build it shares', async () => {
            const tar = makeTar([{ name: 'kept.txt', content: 'x' }]);
            let calls = 0;
            s3.getObjectStream.mockImplementation(() => {
                calls++;
                // The first build never ends on its own, so only its abandonment settles it.
                return calls === 1
                    ? of(new ReadableStream<Uint8Array>({ start: () => undefined }))
                    : from(bytesOf(tar)('whole'));
            });
            const first = connector.listItems(scoped, 'team/b.tar!/').subscribe();
            await new Promise(resolve => setTimeout(resolve));
            const second = firstValueFrom(connector.listItems(scoped, 'team/b.tar!/'));
            await new Promise(resolve => setTimeout(resolve));
            first.unsubscribe();

            expect((await second).rows.map(r => r.name)).toEqual(['kept.txt']);
            expect(calls).toBe(2);
        });

        it('refuses a change inside the archive without reaching storage', async () => {
            await expect(lastValueFrom(connector.delete(scoped, 'team/a.zip!/top.txt'))).rejects.toThrowError(/can't be changed/);
            expect(s3.deleteObject).not.toHaveBeenCalled();
        });
    });
});
