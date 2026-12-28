import { TestBed } from '@angular/core/testing';
import { NgZone } from '@angular/core';
import { HTTP_INTERCEPTORS, HttpHandler, HttpRequest } from '@angular/common/http';
import { HttpClientTestingModule, HttpTestingController, TestRequest } from '@angular/common/http/testing';
import { firstValueFrom, of } from 'rxjs';
import { CompleteMultipartUploadCommand, CreateMultipartUploadCommand, UploadPartCommand, } from '@aws-sdk/client-s3';
import { MixedConnectionCopyService } from './mixed-connection-copy.service';
import { S3LocalService } from './extension/s3-local.service';
import { AnonymousProbe } from '../../../../service/runtime/anonymous-probe';
import { BucketRegionCacheService } from './extension/bucket-region-cache.service';
import { S3ClientService } from './extension/s3-client.service';
import { S3BackendService } from './backend/s3-backend.service';
import { RELAY_PART_BYTES } from '../../service/multipart-plan';
import { CredentialsStorageService } from '../../service/credentials-storage.service';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { S3Object } from '../../service/dto/s3-object';
import { PackagedOriginAccessService } from '../../../../service/packaged-origin-access.service';
import { fakeS3Client } from './testing/fake-s3-client';
import { spyObj } from '../../../../../testing/spy-obj';

const DEVICE = { connectionId: 'dev', rootId: 'device-bucket' } as any;
const ACCOUNT = { connectionId: 'acct', rootId: 'account-bucket' } as any;
const SOURCE_URL = 'https://s3.example.com/obj?sig';

// Drives the REAL local service and the real pipeline onto a fake client: every other spec
// stubs one side or the other, so this is the only place the ranged reads of the account
// object are seen to land, part for part, in the device's own multipart commands.
describe('MixedConnectionCopyService copies an account object onto a device part by part', () => {
    let service: MixedConnectionCopyService;
    let http: HttpTestingController;
    let sent: any[];
    /** Whether each SDK command, and each backend read, was issued inside the Angular zone. */
    let sentInZone: boolean[];
    let readInZone: boolean[];

    beforeEach(() => {
        sent = [];
        sentInZone = [];
        readInZone = [];
        const backend = spyObj<S3BackendService>('S3BackendService', ['getMetadata', 'getInternalPresignedLink']);
        backend.getInternalPresignedLink.mockReturnValue(of({ presignedLink: SOURCE_URL }));
        backend.getMetadata.mockImplementation(() => of(metadata));
        const originAccess = spyObj<PackagedOriginAccessService>('PackagedOriginAccessService', ['ensureForTransferUrl']);
        originAccess.ensureForTransferUrl.mockResolvedValue(true);
        const creds = spyObj<CredentialsStorageService>('CredentialsStorageService', ['getS3']);
        creds.getS3.mockResolvedValue({ connectionId: 'dev', serviceEndpoint: 'https://dev.example.com' } as any);
        const clients = spyObj<S3ClientService>('S3ClientService', ['getS3Client']);
        clients.getS3Client.mockResolvedValue(fakeS3Client(async (command: any) => {
            sent.push(command);
            sentInZone.push(NgZone.isInAngularZone());
            if (command instanceof CreateMultipartUploadCommand) {
                return { UploadId: 'u-1' };
            }
            if (command instanceof UploadPartCommand) {
                return { ETag: `"p${command.input.PartNumber}"` };
            }
            return {};
        }));

        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [
                MixedConnectionCopyService,
                S3LocalService,
                // S3LocalService.checkExposure's two collaborators: neither resolves on its own
                // in a test injector, and this suite never calls it.
                { provide: AnonymousProbe, useValue: { available: false, get: () => Promise.resolve({ status: 0 }) } },
                { provide: BucketRegionCacheService, useValue: spyObj<BucketRegionCacheService>('BucketRegionCacheService', ['get', 'set', 'clearConnection']) },
                { provide: S3BackendService, useValue: backend },
                { provide: S3ClientService, useValue: clients },
                { provide: CredentialsStorageService, useValue: creds },
                { provide: PackagedOriginAccessService, useValue: originAccess },
                { provide: HTTP_INTERCEPTORS, multi: true, useValue: {
                        intercept: (request: HttpRequest<unknown>, next: HttpHandler) => {
                            readInZone.push(NgZone.isInAngularZone());
                            return next.handle(request);
                        },
                    } },
            ],
        });
        service = TestBed.inject(MixedConnectionCopyService);
        http = TestBed.inject(HttpTestingController);
    });

    let metadata: ObjectMetadata;
    const describeSource = (size: number) => metadata = {
        metadata: [
            { key: 'etag', value: '"e1"' }, { key: 'content-length', value: String(size) },
            { key: 'content-type', value: 'application/octet-stream' },
        ],
        userMetadata: [],
    } as unknown as ObjectMetadata;

    /** The reads are issued by the pipeline on its own schedule, two at a time, so each is
     *  answered as it appears with as many bytes as it asked for. `answer` says where the
     *  response lands: a real XHR delivers in the zone that sent it, a flush in the caller's. */
    async function answerReads(count: number, answer = (flush: () => void) => flush()): Promise<TestRequest[]> {
        const answered: TestRequest[] = [];
        for (let attempt = 0; attempt < 600 && answered.length < count; attempt++) {
            for (const request of http.match(candidate => candidate.url === SOURCE_URL)) {
                const [from, to] = request.request.headers.get('Range')!.slice('bytes='.length).split('-').map(Number);
                answer(() => request.flush(new ArrayBuffer(to - from + 1)));
                answered.push(request);
            }
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        if (answered.length < count) {
            throw new Error(`the relay read the source ${answered.length} times, not ${count}`);
        }
        return answered;
    }

    it('reads each part by range, pinned to the ETag, and writes it as that part', async () => {
        // Just over the multipart threshold: two full parts and one byte.
        const size = 2 * RELAY_PART_BYTES + 1;
        describeSource(size);

        const copied = firstValueFrom(service.copy(ACCOUNT, ConnectionTypeEnum.cloud, { key: 'big.bin', size } as S3Object, DEVICE, ConnectionTypeEnum.local, 'in/big.bin'));
        const requests = await answerReads(3);
        const result = await copied;

        expect(requests.map(r => r.request.headers.get('Range')).sort()).toEqual([
            `bytes=0-${RELAY_PART_BYTES - 1}`, `bytes=${RELAY_PART_BYTES}-${2 * RELAY_PART_BYTES - 1}`,
            `bytes=${2 * RELAY_PART_BYTES}-${2 * RELAY_PART_BYTES}`,
        ].sort());
        expect(requests.every(r => r.request.headers.get('If-Match') === '"e1"')).toBe(true);
        const parts = sent.filter(c => c instanceof UploadPartCommand).map(c => c.input);
        expect(parts.every(p => p.Body instanceof Blob), 'parts are handed over as Blobs').toBe(true);
        expect(parts.map(p => [p.PartNumber, (p.Body as Blob).size]).sort((a, b) => a[0] - b[0]))
            .toEqual([[1, RELAY_PART_BYTES], [2, RELAY_PART_BYTES], [3, 1]]);
        expect(parts.every(p => p.Bucket === 'device-bucket' && p.Key === 'in/big.bin' && p.UploadId === 'u-1')).toBe(true);
        const complete = sent.find(c => c instanceof CompleteMultipartUploadCommand).input;
        expect(complete.MultipartUpload.Parts).toEqual([
            { PartNumber: 1, ETag: '"p1"' }, { PartNumber: 2, ETag: '"p2"' }, { PartNumber: 3, ETag: '"p3"' },
        ]);
        expect(result.destinationObject.key).toBe('in/big.bin');
        expect(result.destinationObject.size).toBe(size);
    });

    // The device write is a run of SDK commands and runs outside the zone, or a folder of
    // small objects costs a change detection pass per turn of each one's wire. The account
    // reads go through HttpClient, whose interceptors answer a 401 by sending the user to
    // log in, and that wants the zone.
    it('writes through the SDK outside the Angular zone and reads the account inside it', async () => {
        const size = 2 * RELAY_PART_BYTES + 1;
        describeSource(size);
        const zone = TestBed.inject(NgZone);

        const copied = zone.run(() => firstValueFrom(service.copy(ACCOUNT, ConnectionTypeEnum.cloud, { key: 'big.bin', size } as S3Object, DEVICE, ConnectionTypeEnum.local, 'in/big.bin')));
        await answerReads(3, flush => zone.run(flush));
        await copied;

        expect(sentInZone.length).toBeGreaterThanOrEqual(5);
        expect(sentInZone.every(inside => !inside), 'SDK commands in the zone').toBe(true);
        expect(readInZone.length).toBe(3);
        expect(readInZone.every(inside => inside), 'account reads outside the zone').toBe(true);
    });
});
