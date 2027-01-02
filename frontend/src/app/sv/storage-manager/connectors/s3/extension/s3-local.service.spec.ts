import type { Mock, MockedObject, MockInstance } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { NgZone } from '@angular/core';
import { pageCanLoad, S3LocalService } from './s3-local.service';
import { S3ClientService } from './s3-client.service';
import { CredentialsStorageService } from '../../../service/credentials-storage.service';
import { firstValueFrom, lastValueFrom, of, tap, toArray } from 'rxjs';
import { AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CopyObjectCommand, CreateMultipartUploadCommand, DeleteObjectCommand, UploadPartCopyCommand, DeleteObjectsCommand, GetBucketVersioningCommand, GetObjectCommand, HeadBucketCommand, HeadObjectCommand, ListBucketsCommand, ListMultipartUploadsCommand, ListObjectsV2Command, ListObjectVersionsCommand, ListPartsCommand, S3Client } from '@aws-sdk/client-s3';
import { WriteConflict } from '../../../service/dto/stored-file';
import { PartialDeleteError } from '../../../service/dto/partial-delete-error';
import { DeleteStoppedError } from '../../../service/dto/delete-summary';
import { SourceChangedError } from '../../../service/multipart-errors';
import { fakeS3Client, ticksDuring, ticksFromOutside } from '../testing/fake-s3-client';
import { AnonymousProbe, ProbeAnswer } from '../../../../../service/runtime/anonymous-probe';
import { BucketRegionCacheService } from './bucket-region-cache.service';
import { CHUNK_OBJECTS, CHUNK_PAGES } from '../../../service/dto/bucket-size';
import { HostPermissions } from '../../../../../service/runtime/host-permissions';
import { environment } from '../../../../../../environments/environment';
import { UnsupportedOnTarget } from '../../../service/dto/unsupported-on-target';
import { spyObj } from '../../../../../../testing/spy-obj';

/** A stand-in for whichever AnonymousProbe concrete the target binds. `available` is mutable
 *  so a test can ask what a target that cannot probe at all reports. */
interface ProbeStub {
    available: boolean;
    get: Mock;
}

function probeStub(answer: ProbeAnswer = { status: 0, failure: 'blocked' }): ProbeStub {
    return { available: true, get: vi.fn().mockResolvedValue(answer) };
}

function regionCacheStub(region?: string): MockedObject<BucketRegionCacheService> {
    const cache = spyObj<BucketRegionCacheService>('BucketRegionCacheService', ['get', 'set', 'clearConnection']);
    cache.get.mockResolvedValue(region);
    return cache;
}

/** Every TestBed in this file builds the real S3LocalService, which now takes the two
 *  collaborators checkExposure needs. Neither resolves on its own in a test injector:
 *  AnonymousProbe is an abstract each target binds, and BucketRegionCacheService wants a
 *  KeyValueStorage. */
function exposureDeps(probe: ProbeStub = probeStub(), cache = regionCacheStub()): any[] {
    return [
        { provide: AnonymousProbe, useValue: probe },
        { provide: BucketRegionCacheService, useValue: cache },
    ];
}


/**
 * The real correcting and signing clients over the spec's own `createS3Client`: the correction is
 * S3ClientService's (its own spec covers it), and these specs drive it through their stubs. A stub
 * gets a `config.region` that answers the region the correction has reached.
 */
function withRealRegionClients(mock: MockedObject<S3ClientService>): void {
    const cache = { set: () => Promise.resolve(), get: () => Promise.resolve(undefined), assume: () => undefined };
    const real = new S3ClientService({} as any, cache as any, new NgZone({}));
    (real as any).createS3Client = (...args: any[]) => {
        const client = (mock.createS3Client as any)(...args);
        const region = args[3];
        client.config ??= { region: typeof region === 'function' ? region : async () => region };
        return client;
    };
    mock.correctingClient.mockImplementation((...args: any[]) => (real.correctingClient as any)(...args));
    mock.signingClient.mockImplementation((...args: any[]) => (real.signingClient as any)(...args));
}

/** The region a stub client is signing for now, for a stub built with a region or a region provider. */
async function regionNow(region: any): Promise<string | undefined> {
    return typeof region === 'function' ? region() : region;
}

describe('S3LocalService', () => {
    let service: S3LocalService;
    let s3ClientServiceMock: MockedObject<S3ClientService>;
    let credentialsStorageServiceMock: MockedObject<CredentialsStorageService>;

    // Stand-in for a real S3Client: the probes install a header-capture middleware on
    // whatever createS3Client hands back, so the stub has to carry a middlewareStack.
    function clientStub(send: (cmd: any) => Promise<any>): any {
        return { send, middlewareStack: { add: () => { } } };
    }

    // Like clientStub, but runs the installed middleware so captureResponseHeaders sees `headers`.
    function headerClientStub(output: any, headers: Record<string, string>): any {
        const middleware: any[] = [];
        return {
            middlewareStack: { add: (mw: any) => middleware.push(mw) },
            send: async (cmd: any) => {
                const terminal = async () => ({ response: { headers }, output });
                const handler = middleware.reduce((next, mw) => mw(next), terminal);
                return (await handler({ input: cmd })).output;
            },
        };
    }

    beforeEach(() => {
        s3ClientServiceMock = spyObj<S3ClientService>('S3ClientService', ['getS3Client', 'createS3Client', 'correctingClient', 'signingClient']);
        withRealRegionClients(s3ClientServiceMock);
        credentialsStorageServiceMock = spyObj<CredentialsStorageService>('CredentialsStorageService', ['getS3', 'put', 'remove', 'getAll']);

        TestBed.configureTestingModule({
            providers: [
                S3LocalService,
                ...exposureDeps(),
                { provide: S3ClientService, useValue: s3ClientServiceMock },
                { provide: CredentialsStorageService, useValue: credentialsStorageServiceMock },
            ]
        });
        service = TestBed.inject(S3LocalService);
    });

    it('should be created', () => {
        expect(service).toBeTruthy();
    });

    describe('generatePresignedLink', () => {
        it('returns a presigned URL containing SigV4 signature for the requested key and TTL', async () => {
            const fakeConnection = {
                accessKey: 'AKIA_TEST',
                secretKey: 'secret_test',
                serviceEndpoint: 'https://s3.us-east-1.amazonaws.com',
                region: 'us-east-1',
                pathStyle: false,
            };
            const realClient = new S3Client({
                region: 'us-east-1',
                credentials: { accessKeyId: fakeConnection.accessKey, secretAccessKey: fakeConnection.secretKey },
                endpoint: fakeConnection.serviceEndpoint,
                forcePathStyle: false,
            });
            credentialsStorageServiceMock.getS3.mockResolvedValue(fakeConnection as any);
            s3ClientServiceMock.getS3Client.mockResolvedValue(realClient);

            const descriptor = { connectionId: 'conn-1', rootId: 'my-bucket' };
            const result = await firstValueFrom(service.generatePresignedLink(descriptor, 'report.pdf', 3600));

            expect(result.presignedLink).toContain('X-Amz-Signature=');
            expect(result.presignedLink).toContain('X-Amz-Expires=3600');
            expect(result.presignedLink).toContain('report.pdf');
            expect(result.presignedLink).toContain('my-bucket');
        });

        // The presigner signs with the raw device clock unless told otherwise.
        it('signs with the clock offset the client has learned', async () => {
            const HOUR = 3_600_000;
            credentialsStorageServiceMock.getS3.mockResolvedValue({} as any);
            s3ClientServiceMock.getS3Client.mockResolvedValue(new S3Client({
                region: 'us-east-1',
                credentials: { accessKeyId: 'AK', secretAccessKey: 'SK' },
                systemClockOffset: HOUR,
            }));

            const { presignedLink } = await firstValueFrom(service.generatePresignedLink({ connectionId: 'conn-1', rootId: 'b' }, 'k', 60));

            const stamp = new URL(presignedLink).searchParams.get('X-Amz-Date');
            const signedAt = Date.parse(stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
            expect(signedAt - Date.now()).toBeGreaterThan(HOUR - 60_000);
        });
    });

    describe('getViewLink', () => {
        // A viewer used to get an object URL of the whole object, read before anything played.
        it('signs a GET for the viewer to stream, and reads nothing', async () => {
            const realClient = new S3Client({
                region: 'us-east-1',
                credentials: { accessKeyId: 'AK', secretAccessKey: 'SK' },
                endpoint: 'https://s3.us-east-1.amazonaws.com',
            });
            const send = vi.spyOn(realClient, 'send');
            credentialsStorageServiceMock.getS3.mockResolvedValue({} as any);
            s3ClientServiceMock.getS3Client.mockResolvedValue(realClient);

            const link = await firstValueFrom(service.getViewLink({ connectionId: 'conn-1', rootId: 'my-bucket' }, 'movies/clip.mp4'));

            expect(link).toMatch(/^https:\/\//);
            expect(link).toContain('X-Amz-Signature=');
            expect(link).toContain('X-Amz-Expires=3600');
            expect(link).toContain('movies/clip.mp4');
            expect(send).not.toHaveBeenCalled();
        });

        // The page would load it as mixed content, upgraded to an https the endpoint does not serve.
        it('offers no link for a plain-http endpoint off this machine', async () => {
            credentialsStorageServiceMock.getS3.mockResolvedValue({} as any);
            s3ClientServiceMock.getS3Client.mockResolvedValue(new S3Client({
                region: 'us-east-1',
                credentials: { accessKeyId: 'AK', secretAccessKey: 'SK' },
                endpoint: 'http://192.168.1.20:9000',
                forcePathStyle: true,
            }));

            expect(await firstValueFrom(service.getViewLink({ connectionId: 'conn-1', rootId: 'b' }, 'clip.mp4')))
                .toBeUndefined();
        });
    });

    describe('getTabLink', () => {
        const client = () => new S3Client({
            region: 'us-east-1',
            credentials: { accessKeyId: 'AK', secretAccessKey: 'SK' },
            endpoint: 'https://s3.us-east-1.amazonaws.com',
        });
        const tabLink = async (key: string) => {
            credentialsStorageServiceMock.getS3.mockResolvedValue({} as any);
            s3ClientServiceMock.getS3Client.mockResolvedValue(client());
            return new URL(await firstValueFrom(service.getTabLink({ connectionId: 'conn-1', rootId: 'b' }, key)))
                .searchParams;
        };

        // Open in new tab downloaded a photo stored as application/octet-stream.
        it('shows a passive file inline, typed by its name', async () => {
            const params = await tabLink('pics/photo.JPG');
            expect(params.get('response-content-type')).toBe('image/jpeg');
            expect(params.get('response-content-disposition')).toBe('inline');
        });

        // Answered with its stored text/html, a plain link ran these scripts on the bucket's origin.
        for (const key of ['page.html', 'icon.svg', 'feed.xml', 'app.js', 'blob']) {
            it(`signs ${key} as an attachment, with its stored type`, async () => {
                const params = await tabLink(key);
                expect(params.has('response-content-type')).toBe(false);
                expect(params.get('response-content-disposition')).toBe(`attachment; filename*=UTF-8''${key}`);
            });
        }

        it('names an attachment by the file, escaped', async () => {
            expect((await tabLink('docs/Grüße page.html')).get('response-content-disposition'))
                .toBe(`attachment; filename*=UTF-8''Gr%C3%BC%C3%9Fe%20page.html`);
        });

        it('leaves the viewer\'s own link and a share link as the object was stored', async () => {
            credentialsStorageServiceMock.getS3.mockResolvedValue({} as any);
            s3ClientServiceMock.getS3Client.mockResolvedValue(client());
            const scope = { connectionId: 'conn-1', rootId: 'b' };
            expect(await firstValueFrom(service.getViewLink(scope, 'photo.jpg'))).not.toContain('response-content');
            const { presignedLink } = await firstValueFrom(service.generatePresignedLink(scope, 'photo.jpg', 60));
            expect(presignedLink).not.toContain('response-content');
        });
    });

    describe('getSaveLink', () => {
        const saveLink = async (key: string, endpoint = 'https://s3.example.com', sessionToken?: string) => {
            credentialsStorageServiceMock.getS3.mockResolvedValue({} as any);
            s3ClientServiceMock.getS3Client.mockResolvedValue(new S3Client({
                region: 'us-east-1', endpoint, forcePathStyle: true,
                credentials: { accessKeyId: 'AK', secretAccessKey: 'SK', sessionToken },
            }));
            const link = await firstValueFrom(service.getSaveLink({ connectionId: 'conn-1', rootId: 'b' }, key));
            return link && new URL(link).searchParams;
        };

        it('is always an attachment, a passive file included, named safely', async () => {
            expect((await saveLink('pics/photo.jpg')).get('response-content-disposition'))
                .toBe(`attachment; filename*=UTF-8''photo.jpg`);
            expect((await saveLink(`a/it's (1)*.txt`)).get('response-content-disposition'))
                .toBe(`attachment; filename*=UTF-8''it%27s%20%281%29%2A.txt`);
        });

        it('carries an assumed role\'s session token', async () => {
            expect((await saveLink('a.txt', undefined, 'TOKEN')).get('X-Amz-Security-Token')).toBe('TOKEN');
        });

        it('is no link for a plain-http server off this machine, whose downloads Chrome distrusts', async () => {
            expect(await saveLink('a.txt', 'http://192.168.1.20:9000')).toBeUndefined();
        });
    });

    describe('getVersionLink', () => {
        const versionLink = async (inline: boolean, endpoint: string) => {
            credentialsStorageServiceMock.getS3.mockResolvedValue({} as any);
            s3ClientServiceMock.getS3Client.mockResolvedValue(new S3Client({
                region: 'us-east-1', endpoint, forcePathStyle: true, credentials: { accessKeyId: 'AK', secretAccessKey: 'SK' },
            }));
            return firstValueFrom(service.getVersionLink({ connectionId: 'conn-1', rootId: 'b' }, { key: 'pics/a.jpg', versionId: 'v1' }, inline));
        };

        it('is signed for the version', async () => {
            expect(new URL((await versionLink(false, 'https://s3.example.com'))!).searchParams.get('versionId')).toBe('v1');
        });

        it('is no link for the page to load from a plain-http server off this machine, but a tab still gets one', async () => {
            expect(await versionLink(false, 'http://192.168.1.20:9000')).toBeUndefined();
            expect(await versionLink(true, 'http://192.168.1.20:9000')).toMatch(/^http:/);
        });
    });

    describe('pageCanLoad', () => {
        it('takes https and loopback, and nothing else', () => {
            expect(pageCanLoad('https://s3.example.com/b/k?X-Amz-Signature=a')).toBe(true);
            expect(pageCanLoad('http://127.0.0.1:4566/b/k')).toBe(true);
            expect(pageCanLoad('http://localhost:9000/b/k')).toBe(true);
            expect(pageCanLoad('http://[::1]:9000/b/k')).toBe(true);
            expect(pageCanLoad('http://192.168.1.20:9000/b/k')).toBe(false);
            expect(pageCanLoad('http://127.0.0.1.evil.com/b/k')).toBe(false);
            expect(pageCanLoad('not a url')).toBe(false);
        });
    });

    describe('probeScopedConnection', () => {
        const conn = {
            accessKey: 'AK', secretKey: 'SK', serviceEndpoint: 's3.example.com',
            region: 'us-east-1', pathStyle: false,
        } as any;
        let sendSpy: Mock;

        function routeSend(handlers: {
            list: () => Promise<any>;
            head?: () => Promise<any>;
        }) {
            sendSpy.mockImplementation((cmd: any) => {
                if (cmd instanceof ListObjectsV2Command)
                    return handlers.list();
                if (cmd instanceof HeadBucketCommand)
                    return handlers.head ? handlers.head() : Promise.resolve({});
                return Promise.reject(new Error('unexpected command'));
            });
        }

        beforeEach(() => {
            sendSpy = vi.fn();
            s3ClientServiceMock.createS3Client.mockReturnValue(clientStub(sendSpy));
        });

        it('passes when the prefixed list succeeds and never calls HeadBucket (prefix-only user)', async () => {
            routeSend({
                list: () => Promise.resolve({ Contents: [{ Key: 'team/x' }] }),
                head: () => Promise.reject({ name: 'AccessDenied' }), // would be denied; must not be consulted
            });
            const { result } = await firstValueFrom(service.probeScopedConnection(conn, 'mybucket', 'team/'));
            expect(result).toEqual({ mode: 'scoped', bucket: 'mybucket', prefix: 'team/', region: conn.region });
            const headCalls = vi.mocked(sendSpy).mock.calls.filter(c => c[0] instanceof HeadBucketCommand);
            expect(headCalls.length).toBe(0);
        });

        it('list AccessDenied + head OK -> phase=list-objects (PrefixForbidden)', async () => {
            routeSend({ list: () => Promise.reject({ name: 'AccessDenied' }), head: () => Promise.resolve({}) });
            await expect(firstValueFrom(service.probeScopedConnection(conn, 'mybucket', 'team/'))).rejects.toEqual(expect.objectContaining({ name: 'AccessDenied', phase: 'list-objects' }));
        });

        it('list AccessDenied + head AccessDenied -> phase=head-bucket (BucketForbidden)', async () => {
            routeSend({ list: () => Promise.reject({ name: 'AccessDenied' }), head: () => Promise.reject({ name: 'AccessDenied' }) });
            await expect(firstValueFrom(service.probeScopedConnection(conn, 'mybucket', 'team/'))).rejects.toEqual(expect.objectContaining({ name: 'AccessDenied', phase: 'head-bucket' }));
        });

        it('list NoSuchBucket -> NoSuchBucket (head not needed)', async () => {
            routeSend({ list: () => Promise.reject({ name: 'NoSuchBucket' }) });
            await expect(firstValueFrom(service.probeScopedConnection(conn, 'mybucket', 'team/'))).rejects.toEqual(expect.objectContaining({ name: 'NoSuchBucket' }));
        });

        it('list AccessDenied + head NoSuchBucket -> NoSuchBucket', async () => {
            routeSend({ list: () => Promise.reject({ name: 'AccessDenied' }), head: () => Promise.reject({ name: 'NoSuchBucket' }) });
            await expect(firstValueFrom(service.probeScopedConnection(conn, 'mybucket', 'team/'))).rejects.toEqual(expect.objectContaining({ name: 'NoSuchBucket' }));
        });

        // The HeadBucket error is what says WHY the bucket is invisible. Today it is
        // used only to set `phase` and then thrown away.
        it('attaches the advisory HeadBucket error rather than discarding it', async () => {
            routeSend({
                list: () => Promise.reject({ name: 'AccessDenied' }),
                head: () => Promise.reject({ name: 'AccessDenied', $metadata: { httpStatusCode: 403, requestId: 'HEAD-REQ' } }),
            });
            await expect(firstValueFrom(service.probeScopedConnection(conn, 'mybucket', 'team/'))).rejects.toEqual(expect.objectContaining({
                phase: 'head-bucket',
                probe: expect.objectContaining({
                    headBucket: expect.objectContaining({ $metadata: expect.objectContaining({ requestId: 'HEAD-REQ' }) }),
                }),
            }));
        });

        it('attaches it on the NoSuchBucket rename branch too', async () => {
            routeSend({
                list: () => Promise.reject({ name: 'AccessDenied' }),
                head: () => Promise.reject({ name: 'NoSuchBucket' }),
            });
            await expect(firstValueFrom(service.probeScopedConnection(conn, 'mybucket', 'team/'))).rejects.toEqual(expect.objectContaining({
                name: 'NoSuchBucket',
                probe: expect.objectContaining({ headBucket: expect.objectContaining({ name: 'NoSuchBucket' }) }),
            }));
        });

        it('list TypeError -> HostNameError', async () => {
            routeSend({ list: () => Promise.reject(new TypeError('fetch failed')) });
            await expect(firstValueFrom(service.probeScopedConnection(conn, 'mybucket', 'team/'))).rejects.toEqual(expect.objectContaining({ name: 'HostNameError' }));
        });

        // With an SDK-derived host the SDK follows a 301 itself, so the retry never fires and
        // the built-with region stays wrong; the response header is the region that answered.
        it('reports the region from x-amz-bucket-region when the SDK redirected internally', async () => {
            s3ClientServiceMock.createS3Client.mockReturnValue(headerClientStub({ Contents: [] }, { 'x-amz-bucket-region': 'eu-central-1' }));

            const { result } = await firstValueFrom(service.probeScopedConnection({ ...conn, region: 'us-east-1' }, 'mybucket', 'team/'));

            expect(result.region).toBe('eu-central-1');
        });

        it('self-corrects region on the probe list (AuthorizationHeaderMalformed -> retry succeeds)', async () => {
            let listCalls = 0;
            s3ClientServiceMock.createS3Client.mockImplementation((_ak, _sk, _ep, region) => clientStub(async (cmd: any) => {
                if (cmd instanceof ListObjectsV2Command) {
                    listCalls++;
                    if (await regionNow(region) === 'us-east-1') {
                        return Promise.reject({ name: 'AuthorizationHeaderMalformed', $response: { headers: { 'x-amz-bucket-region': 'eu-west-1' } } });
                    }
                    return Promise.resolve({ Contents: [] });
                }
                return Promise.resolve({});
            }));
            const { result } = await firstValueFrom(service.probeScopedConnection({ ...conn, region: '' }, 'mybucket', 'team/'));
            expect(result.mode).toBe('scoped');
            expect(listCalls).toBe(2);
        });

        it('refines using the corrected region after a region retry that still denies (head OK -> list-objects)', async () => {
            // Blank region: list redirects to eu-west-1, the retried list is AccessDenied,
            // but HeadBucket succeeds in eu-west-1. The advisory head MUST run in the corrected
            // region (not the stale blank region) to classify this as PrefixForbidden.
            s3ClientServiceMock.createS3Client.mockImplementation((_ak, _sk, _ep, region) => clientStub(async (cmd: any) => {
                if (cmd instanceof ListObjectsV2Command) {
                    return (await regionNow(region) === 'us-east-1')
                        ? Promise.reject({ name: 'AuthorizationHeaderMalformed', $response: { headers: { 'x-amz-bucket-region': 'eu-west-1' } } })
                        : Promise.reject({ name: 'AccessDenied' });
                }
                // HeadBucket: reachable only in the corrected region; wrong region redirects.
                return await regionNow(region) === 'eu-west-1'
                    ? Promise.resolve({})
                    : Promise.reject({ name: 'AuthorizationHeaderMalformed', $response: { headers: { 'x-amz-bucket-region': 'eu-west-1' } } });
            }));
            await expect(firstValueFrom(service.probeScopedConnection({ ...conn, region: '' }, 'mybucket', 'team/'))).rejects.toEqual(expect.objectContaining({ name: 'AccessDenied', phase: 'list-objects' }));
        });

        it('threads the assume-role sessionToken through to createS3Client', async () => {
            // Guard the assume-role plumbing: probe receives a sessionToken (resolved
            // upstream by S3LocalConnectionService) and must hand it to createS3Client as
            // the 7th positional arg so the SigV4 signer includes it.
            routeSend({ list: () => Promise.resolve({ Contents: [] }) });
            await firstValueFrom(service.probeScopedConnection(conn, 'mybucket', 'team/', 'SESSION_TOKEN_ABC'));
            expect(s3ClientServiceMock.createS3Client).toHaveBeenCalledWith(conn.accessKey, conn.secretKey, conn.serviceEndpoint, expect.any(Function), conn.pathStyle, 0, 'SESSION_TOKEN_ABC');
        });
    });

    describe('getBucketsOfConnection', () => {
        const conn = {
            accessKey: 'AK', secretKey: 'SK', serviceEndpoint: 's3.eu-central-1.wasabisys.com',
            region: '', pathStyle: false,
        } as any;

        // A fresh Wasabi/B2 connection tests with a blank region. The regional host rejects a
        // default-region signature, and ListBuckets carries no redirect the SDK follows by itself.
        it('starts ListBuckets in the region the endpoint names, saving the refused call', async () => {
            const regions: string[] = [];
            s3ClientServiceMock.createS3Client.mockImplementation((_ak, _sk, _ep, region) => clientStub(async () => {
                regions.push(await regionNow(region));
                return { Buckets: [{ Name: 'b1' }] };
            }));

            const { region } = await firstValueFrom(service.getBucketsOfConnection(conn));

            expect(regions).toEqual(['eu-central-1']);
            // A guess it started from and kept is not reported: the form would make it the
            // user's region, and it would no longer be corrected.
            expect(region).toBeUndefined();
        });

        it('self-corrects region on ListBuckets (AuthorizationHeaderMalformed -> retry succeeds)', async () => {
            const bare = { ...conn, serviceEndpoint: 's3.wasabisys.com' };
            let calls = 0;
            s3ClientServiceMock.createS3Client.mockImplementation((_ak, _sk, _ep, region) => clientStub(async (cmd: any) => {
                expect(cmd instanceof ListBucketsCommand).toBe(true);
                calls++;
                if (await regionNow(region) === 'us-east-1') {
                    return Promise.reject({ name: 'AuthorizationHeaderMalformed', $response: { headers: { 'x-amz-bucket-region': 'eu-central-1' } } });
                }
                return Promise.resolve({ Buckets: [{ Name: 'b1' }] });
            }));

            const { buckets, region } = await firstValueFrom(service.getBucketsOfConnection(bare));

            expect(buckets).toEqual(['b1']);
            expect(calls).toBe(2);
            expect(region).toBe('eu-central-1');
        });

        // The form adopts this on success, so a wrong-but-explicit region is corrected
        // before it is saved instead of failing the first browse.
        // isConnectivityError keys on this invented name; the grant-recovery pre-filter
        // silently stops matching ListBuckets failures if the remap is lost.
        it('maps a fetch TypeError to HostNameError', async () => {
            s3ClientServiceMock.createS3Client.mockImplementation(() => clientStub(() => Promise.reject(new TypeError('Failed to fetch'))));

            await expect(firstValueFrom(service.getBucketsOfConnection(conn))).rejects.toEqual(expect.objectContaining({ name: 'HostNameError' }));
        });

        it('prefers x-amz-bucket-region from the response over the region it was built with', async () => {
            s3ClientServiceMock.createS3Client.mockReturnValue(headerClientStub({ Buckets: [] }, { 'x-amz-bucket-region': 'eu-central-1' }));

            const { region } = await firstValueFrom(service.getBucketsOfConnection({ ...conn, region: 'us-east-1' }));

            expect(region).toBe('eu-central-1');
        });

        it('reports the region it succeeded in when no retry was needed', async () => {
            s3ClientServiceMock.createS3Client.mockImplementation(() => clientStub(() => Promise.resolve({ Buckets: [] })));

            const { region } = await firstValueFrom(service.getBucketsOfConnection({ ...conn, region: 'us-east-2' }));

            expect(region).toBe('us-east-2');
        });
    });

    describe('getObjectStream', () => {
        it('yields the response body as a ReadableStream', () => new Promise<void>(resolve => {
            const body = {} as ReadableStream;
            vi.spyOn(service as any, 'getGetObjectCommandOutput').mockReturnValue(of({ Body: body } as any));

            service.getObjectStream({ connectionId: 'c', rootId: 'b' } as any, 'k')
                .subscribe(stream => {
                expect(stream).toBe(body);
                resolve();
            });
        }));
    });
});

describe('S3LocalService.listAllObjectsWithPrefixPrivate cancellation', () => {
    let service: S3LocalService;
    let sendSpy: Mock;
    let s3ClientStub: {
        send: Mock;
    };

    beforeEach(() => {
        sendSpy = vi.fn();
        s3ClientStub = { send: sendSpy };

        TestBed.configureTestingModule({
            providers: [
                S3LocalService,
                ...exposureDeps(),
                { provide: S3ClientService, useValue: { getS3Client: () => Promise.resolve(s3ClientStub) } },
                { provide: CredentialsStorageService, useValue: { getS3: () => Promise.resolve({}) } },
            ],
        });
        service = TestBed.inject(S3LocalService);
    });

    it('does not issue further send calls after unsubscribe()', () => new Promise<void>(resolve => {
        // Hold the first send pending so the test can unsubscribe before it resolves.
        let resolveFirst!: (val: any) => void;
        sendSpy.mockReturnValue(new Promise(res => { resolveFirst = res; }));

        const sub = service
            .listAllObjectsWithPrefixPrivate(s3ClientStub as any, 'bucket', 'prefix')
            .subscribe();

        setTimeout(() => {
            sub.unsubscribe();
            // Resolve with IsTruncated=true; normally this would schedule another send,
            // but the after-await guard must short-circuit because we already unsubscribed.
            resolveFirst({
                Contents: [{ Key: 'k', Size: 1, LastModified: new Date() }],
                IsTruncated: true,
                NextContinuationToken: 'cont-1',
            });
            setTimeout(() => {
                expect(vi.mocked(sendSpy).mock.calls.length).toBe(1);
                resolve();
            }, 30);
        }, 10);
    }));

    it('accepts an optional starting continuationToken', async () => {
        sendSpy.mockReturnValue(Promise.resolve({
            Contents: [{ Key: 'k', Size: 1, LastModified: new Date() }],
            IsTruncated: false,
        }));

        await firstValueFrom(service.listAllObjectsWithPrefixPrivate(s3ClientStub as any, 'bucket', 'prefix', null, 'resume-token'));

        const cmd = vi.mocked(sendSpy).mock.calls[0][0] as ListObjectsV2Command;
        expect(cmd.input.ContinuationToken).toBe('resume-token');
    });
});

describe('S3LocalService against a stubbed S3 client', () => {
    let service: S3LocalService;
    let s3ClientServiceMock: MockedObject<S3ClientService>;
    let credentialsStorageServiceMock: MockedObject<CredentialsStorageService>;
    let sent: any[];
    let listPages: any[];
    let deleteResponses: any[];

    const conn = {
        connectionId: 'c1', accessKey: 'AK', secretKey: 'SK',
        serviceEndpoint: 's3.example.com', region: 'us-east-1', pathStyle: false,
    } as any;
    const descriptor = { connectionId: 'c1', rootId: 'mybucket' };
    const keysOf = (cmd: any) => cmd.input.Delete.Objects.map((obj: any) => obj.Key);

    const page = (keys: string[], next?: string) => ({
        Contents: keys.map(Key => ({ Key, Size: 1, LastModified: new Date() })),
        IsTruncated: !!next,
        NextContinuationToken: next,
    });

    const twoPages = () => [page(['team/a', 'team/b'], 't1'), page(['team/c'])];

    beforeEach(() => {
        sent = [];
        listPages = [];
        deleteResponses = [];
        s3ClientServiceMock = spyObj<S3ClientService>('S3ClientService', ['getS3Client']);
        credentialsStorageServiceMock = spyObj<CredentialsStorageService>('CredentialsStorageService', ['getS3']);

        TestBed.configureTestingModule({
            providers: [
                S3LocalService,
                ...exposureDeps(),
                { provide: S3ClientService, useValue: s3ClientServiceMock },
                { provide: CredentialsStorageService, useValue: credentialsStorageServiceMock },
            ],
        });
        service = TestBed.inject(S3LocalService);
        credentialsStorageServiceMock.getS3.mockResolvedValue(conn);
        s3ClientServiceMock.getS3Client.mockResolvedValue({
            send: (cmd: any) => {
                sent.push(cmd);
                if (cmd instanceof DeleteObjectsCommand) {
                    return Promise.resolve(deleteResponses.shift() ?? { Deleted: keysOf(cmd).map((Key: string) => ({ Key })) });
                }
                return Promise.resolve(listPages.shift() ?? { Contents: [], IsTruncated: false });
            },
        } as any);
    });

    // The prefix a list method derives from its path argument has to reach the ListObjectsV2
    // command; region resolution now lives entirely in S3ClientService.getS3Client.
    describe('list methods derive the listing prefix', () => {
        const prefixOf = () => sent[0].input.Prefix;

        it('listFilesWithCommonPrefixPaged passes the prefix through', async () => {
            await firstValueFrom(service.listFilesWithCommonPrefixPaged(descriptor, 'team/'));
            expect(prefixOf()).toBe('team/');
        });

        it('listFilesAndSubfolders appends the trailing slash to the path', async () => {
            await firstValueFrom(service.listFilesAndSubfolders(descriptor, 'team'));
            expect(prefixOf()).toBe('team/');
        });

        it('listSubfolders appends the trailing slash to the path', async () => {
            await firstValueFrom(service.listSubfolders(descriptor, 'team'));
            expect(prefixOf()).toBe('team/');
        });

        it('getS3BucketObjectsListPromise appends the trailing slash to the path', async () => {
            await service.getS3BucketObjectsListPromise(descriptor, 'team');
            expect(prefixOf()).toBe('team/');
        });

        it('resolves the client per bucket, not per prefix', async () => {
            await firstValueFrom(service.listFilesAndSubfolders(descriptor, 'team'));
            expect(s3ClientServiceMock.getS3Client).toHaveBeenCalledWith(conn, 'mybucket');
        });
    });

    // The one spec holding the self-draining contract on the public method. Everything else either
    // mocks it out or, since the client split, exercises the private half.
    describe('listFilesWithCommonPrefixPaged', () => {
        it('emits one ListPage per S3 page and completes', async () => {
            listPages = twoPages();

            const pages = await lastValueFrom(service.listFilesWithCommonPrefixPaged(descriptor, 'team/').pipe(toArray()));

            expect(pages.map(listPage => listPage.files.map(file => file.key)))
                .toEqual([['team/a', 'team/b'], ['team/c']]);
            expect(pages[0].nextContinuationToken).toBe('t1');
            expect(pages[1].nextContinuationToken).toBeUndefined();
        });

        it('forwards a start token and lists recursively', async () => {
            listPages = [page(['team/c'])];

            await lastValueFrom(service.listFilesWithCommonPrefixPaged(descriptor, 'team/', 't1').pipe(toArray()));

            expect(sent[0].input.ContinuationToken).toBe('t1');
            expect(sent[0].input.Delimiter).toBeUndefined();
        });
    });

    // A view loads a folder as it scrolls, so this is one request and never a drain.
    describe('listFolderPage', () => {
        it('sends one request for one page and hands back its token', async () => {
            listPages = [{
                    Contents: [{ Key: 'team/a.txt', Size: 1, LastModified: new Date() }],
                    CommonPrefixes: [{ Prefix: 'team/sub/' }], IsTruncated: true, NextContinuationToken: 't1',
                }];

            const pages = await lastValueFrom(service.listFolderPage(descriptor, 'team', { token: 't0' }).pipe(toArray()));

            expect(sent.length).toBe(1);
            expect(sent[0].input).toEqual(expect.objectContaining({ Prefix: 'team/', Delimiter: '/', MaxKeys: 1000, ContinuationToken: 't0' }));
            expect(pages.length).toBe(1);
            expect(pages[0].files.map(file => file.key)).toEqual(['team/a.txt', 'team/sub/']);
            expect(pages[0].nextContinuationToken).toBe('t1');
        });

        it('drops the files of a folders-only page and ends without a token', async () => {
            listPages = [{
                    Contents: [{ Key: 'team/a.txt', Size: 1, LastModified: new Date() }],
                    CommonPrefixes: [{ Prefix: 'team/sub/' }], IsTruncated: false,
                }];

            const page = await firstValueFrom(service.listFolderPage(descriptor, 'team', { foldersOnly: true }));

            expect(page.files.map(file => file.key)).toEqual(['team/sub/']);
            expect(page.nextContinuationToken).toBeUndefined();
        });
    });

    describe('folder-level listings collapse their pages', () => {
        it('listFilesAndSubfolders emits once with every page', async () => {
            listPages = [
                { Contents: [{ Key: 'team/a.txt', Size: 1, LastModified: new Date() }], IsTruncated: true, NextContinuationToken: 't1' },
                {
                    Contents: [{ Key: 'team/b.txt', Size: 1, LastModified: new Date() }],
                    CommonPrefixes: [{ Prefix: 'team/sub/' }], IsTruncated: false,
                },
            ];

            const emissions = await lastValueFrom(service.listFilesAndSubfolders(descriptor, 'team').pipe(toArray()));

            expect(emissions.length).toBe(1);
            expect(emissions[0].map(obj => obj.key)).toEqual(['team/a.txt', 'team/b.txt', 'team/sub/']);
        });

        it('listSubfolders emits once with every page', async () => {
            listPages = [
                { CommonPrefixes: [{ Prefix: 'team/x/' }], IsTruncated: true, NextContinuationToken: 't1' },
                { CommonPrefixes: [{ Prefix: 'team/y/' }], IsTruncated: false },
            ];

            const emissions = await lastValueFrom(service.listSubfolders(descriptor, 'team').pipe(toArray()));

            expect(emissions.length).toBe(1);
            expect(emissions[0].map(obj => obj.key)).toEqual(['team/x/', 'team/y/']);
        });

        it('emits an empty array rather than nothing for an empty folder', async () => {
            listPages = [{ Contents: [], IsTruncated: false }];

            const emissions = await lastValueFrom(service.listFilesAndSubfolders(descriptor, 'empty').pipe(toArray()));

            expect(emissions).toEqual([[]]);
        });
    });

    // These await completion, never the first emission: page 2 arrives on a setTimeout(0).
    describe('deleteObjectsWithPrefix', () => {
        const deletes = () => sent.filter(cmd => cmd instanceof DeleteObjectsCommand);
        const lists = () => sent.filter(cmd => cmd instanceof ListObjectsV2Command);

        it('sends one DeleteObjects per listing page, carrying that page keys', async () => {
            listPages = twoPages();

            const summary = await lastValueFrom(service.deleteObjectsWithPrefix(descriptor, 'team/'));

            expect(deletes().length).toBe(2);
            expect(keysOf(deletes()[0])).toEqual(['team/a', 'team/b']);
            expect(keysOf(deletes()[1])).toEqual(['team/c']);
            expect(summary).toEqual({ deleted: 3, errors: [] });
        });

        it('sends no further DeleteObjects once asked to stop', async () => {
            listPages = twoPages();
            const stop = { requested: false };

            const error = await lastValueFrom(service.deleteObjectsWithPrefix(descriptor, 'team/', () => stop.requested = true, stop))
                .catch(failure => failure);

            expect(error).toBeInstanceOf(DeleteStoppedError);
            expect(deletes().length).toBe(1);
        });

        it('still reports what was refused before a stop', async () => {
            listPages = twoPages();
            deleteResponses = [{ Deleted: [{ Key: 'team/a' }], Errors: [{ Key: 'team/b', Code: 'AccessDenied' }] }];
            const stop = { requested: false };

            const error = await lastValueFrom(service.deleteObjectsWithPrefix(descriptor, 'team/', () => stop.requested = true, stop))
                .catch(failure => failure);

            expect(error).toBeInstanceOf(PartialDeleteError);
            expect(deletes().length).toBe(1);
        });

        it('reports the count of each page as its DeleteObjects lands', async () => {
            listPages = twoPages();
            const counts: number[] = [];

            await lastValueFrom(service.deleteObjectsWithPrefix(descriptor, 'team/', page => counts.push(page.count)));

            expect(counts).toEqual([2, 1]);
        });

        it('emits exactly once across a multi-page prefix', async () => {
            listPages = twoPages();
            let emissions = 0;

            await lastValueFrom(service.deleteObjectsWithPrefix(descriptor, 'team/').pipe(tap(() => emissions++)));

            expect(emissions).toBe(1);
        });

        it('surfaces a partial failure reported on a non-final page', async () => {
            listPages = twoPages();
            deleteResponses = [
                { Deleted: [{ Key: 'team/a' }], Errors: [{ Key: 'team/b', Code: 'AccessDenied' }] },
                { Deleted: [{ Key: 'team/c' }] },
            ];

            const error = await lastValueFrom(service.deleteObjectsWithPrefix(descriptor, 'team/'))
                .then(() => { throw new Error('expected the delete to be rejected'); }, (err: PartialDeleteError) => err);

            expect(error).toBeInstanceOf(PartialDeleteError);
            expect(error.deleted).toBe(2);
            expect(error.errors).toEqual([{ key: 'team/b', code: 'AccessDenied' }]);
        });

        it('sends no DeleteObjects when the prefix lists no keys', async () => {
            listPages = [page([])];

            const summary = await lastValueFrom(service.deleteObjectsWithPrefix(descriptor, 'empty/'));

            expect(deletes().length).toBe(0);
            expect(summary).toEqual({ deleted: 0, errors: [] });
        });

        it('resolves one client and one connection record for the whole prefix delete', async () => {
            listPages = twoPages();

            await lastValueFrom(service.deleteObjectsWithPrefix(descriptor, 'team/'));

            expect(s3ClientServiceMock.getS3Client).toHaveBeenCalledTimes(1);
            expect(credentialsStorageServiceMock.getS3).toHaveBeenCalledTimes(1);
            expect(deletes().length).toBe(2);
        });

        it('lists the given prefix, recursively', async () => {
            listPages = twoPages();

            await lastValueFrom(service.deleteObjectsWithPrefix(descriptor, 'team/'));

            expect(lists()[0].input.Prefix).toBe('team/');
            expect(lists()[0].input.Delimiter).toBeUndefined();
        });
    });

    // What a link in a viewed file is looked up with: one HEAD, and a one-key listing only when
    // no object answers, never a page of the folder.
    describe('describeObject', () => {
        const notFound = () => Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
        function answering(head: () => Promise<any>, listing: any): void {
            s3ClientServiceMock.getS3Client.mockResolvedValue({
                send: (cmd: any) => {
                    sent.push(cmd);
                    return cmd instanceof HeadObjectCommand ? head() : Promise.resolve(listing);
                },
            } as any);
        }

        it('answers a file from its HEAD, unstamped, with no listing', async () => {
            const when = new Date('2026-11-01T00:00:00Z');
            answering(async () => ({ ContentLength: 42, LastModified: when, ETag: '"e"' }), {});

            const object = await firstValueFrom(service.describeObject(descriptor, 'docs/a.md'));

            expect(object).toEqual({ bucket: 'mybucket', key: 'docs/a.md', size: 42, lastModified: when.toString() });
            expect(sent.length).toBe(1);
            expect(sent[0].input).toEqual({ Bucket: 'mybucket', Key: 'docs/a.md' });
        });

        it('answers a folder named without its slash from one listing of <key>/', async () => {
            answering(() => Promise.reject(notFound()), { KeyCount: 1, Contents: [{ Key: 'docs/guide/a.md' }] });

            const object = await firstValueFrom(service.describeObject(descriptor, 'docs/guide'));

            expect(object.key).toBe('docs/guide/');
            const list = sent.find(cmd => cmd instanceof ListObjectsV2Command);
            expect(list.input).toEqual({ Bucket: 'mybucket', Prefix: 'docs/guide/', Delimiter: '/', MaxKeys: 1 });
        });

        // Delimited, a folder holding only subfolders answers through CommonPrefixes alone.
        it('answers a folder whose listing holds only a common prefix', async () => {
            answering(() => Promise.reject(notFound()), { CommonPrefixes: [{ Prefix: 'docs/guide/sub/' }] });

            expect((await firstValueFrom(service.describeObject(descriptor, 'docs/guide'))).key).toBe('docs/guide/');
        });

        it('refuses with UnsupportedOnTarget when the folder probe is a 403, so the caller pages', async () => {
            s3ClientServiceMock.getS3Client.mockResolvedValue({
                send: (cmd: any) => {
                    sent.push(cmd);
                    return Promise.reject(cmd instanceof HeadObjectCommand
                        ? notFound()
                        : Object.assign(new Error('Forbidden'), { $metadata: { httpStatusCode: 403 } }));
                },
            } as any);

            await expect(firstValueFrom(service.describeObject(descriptor, 'docs/guide'))).rejects.toEqual(expect.any(UnsupportedOnTarget));
        });

        // With both `docs/guide` and `docs/guide/...` in the bucket, the slash decides.
        it('answers a slashed key from the listing alone, never a HEAD, even where an object of the name exists', async () => {
            answering(async () => ({ ContentLength: 7 }), { KeyCount: 1, Contents: [{ Key: 'docs/guide/a.md' }] });

            const folder = await firstValueFrom(service.describeObject(descriptor, 'docs/guide/'));

            expect(folder).toEqual({ bucket: 'mybucket', key: 'docs/guide/', size: 0, lastModified: undefined });
            expect(sent.some(cmd => cmd instanceof HeadObjectCommand)).toBe(false);
            expect(sent.find(cmd => cmd instanceof ListObjectsV2Command).input)
                .toEqual({ Bucket: 'mybucket', Prefix: 'docs/guide/', Delimiter: '/', MaxKeys: 1 });

            sent.length = 0;
            const file = await firstValueFrom(service.describeObject(descriptor, 'docs/guide'));
            expect(file.key, 'without the slash, the object first').toBe('docs/guide');
            expect(sent.some(cmd => cmd instanceof ListObjectsV2Command)).toBe(false);
        });

        it('answers undefined for a slashed key with nothing under it, though an object of the name exists', async () => {
            answering(async () => ({ ContentLength: 7 }), { KeyCount: 0 });

            expect(await firstValueFrom(service.describeObject(descriptor, 'docs/guide/'))).toBeUndefined();
            expect(sent.some(cmd => cmd instanceof HeadObjectCommand)).toBe(false);
        });

        it('answers undefined where neither an object nor a folder is there', async () => {
            answering(() => Promise.reject(notFound()), { KeyCount: 0 });

            expect(await firstValueFrom(service.describeObject(descriptor, 'docs/missing.md'))).toBeUndefined();
        });

        it('fails with the HEAD\'s own error when it is neither a 404 nor a 403', async () => {
            answering(() => Promise.reject(Object.assign(new Error('Internal'), { $metadata: { httpStatusCode: 500 } })), {});

            await expect(firstValueFrom(service.describeObject(descriptor, 'docs/a.md'))).rejects.toThrowError('Internal');
            expect(sent.some(cmd => cmd instanceof ListObjectsV2Command)).toBe(false);
        });

        // A 403 is a denied GetObject, or a missing key under a policy scoped to a prefix,
        // where the folder's listing may still be allowed.
        it('refuses with UnsupportedOnTarget on a 403, so the caller pages the folder', async () => {
            answering(() => Promise.reject(Object.assign(new Error('Forbidden'), { $metadata: { httpStatusCode: 403 } })), {});

            await expect(firstValueFrom(service.describeObject(descriptor, 'docs/a.md'))).rejects.toEqual(expect.any(UnsupportedOnTarget));
            expect(sent.some(cmd => cmd instanceof ListObjectsV2Command)).toBe(false);
        });
    });
});

/** A response body as the SDK hands it to the browser: a web stream, its bytes arriving in
 *  `chunks` pieces over as many turns of the event loop. */
function streamedBody(bytes: Uint8Array, chunks = 1, beforeEach?: () => void): any {
    const size = Math.ceil(bytes.length / chunks);
    let offset = 0;
    return { transformToWebStream: () => new ReadableStream<Uint8Array>({
            async pull(controller) {
                await new Promise(resolve => setTimeout(resolve));
                beforeEach?.();
                if (offset >= bytes.length) {
                    controller.close();
                    return;
                }
                controller.enqueue(bytes.subarray(offset, offset + size));
                offset += size;
            },
        }) };
}

describe('S3LocalService text files', () => {
    let service: S3LocalService;
    let clients: MockedObject<S3ClientService>;
    let creds: MockedObject<CredentialsStorageService>;
    const sent: any[] = [];

    const scope = { connectionId: 'c1', rootId: 'bucket' } as any;
    const sdkError = (name: string, status: number) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });

    function answering(...answers: ((input: any) => Promise<any>)[]) {
        clients.getS3Client.mockResolvedValue(fakeS3Client(async (cmd: any) => {
            sent.push(cmd.input);
            return answers[Math.min(sent.length, answers.length) - 1](cmd.input);
        }));
    }

    beforeEach(() => {
        sent.length = 0;
        clients = spyObj<S3ClientService>('S3ClientService', ['getS3Client', 'createS3Client']);
        creds = spyObj<CredentialsStorageService>('CredentialsStorageService', ['getS3', 'put', 'remove', 'getAll']);
        creds.getS3.mockResolvedValue({ connectionId: 'c1', serviceEndpoint: 'https://s3.example.com' } as any);

        TestBed.configureTestingModule({
            providers: [
                S3LocalService,
                ...exposureDeps(),
                { provide: S3ClientService, useValue: clients },
                { provide: CredentialsStorageService, useValue: creds },
            ]
        });
        service = TestBed.inject(S3LocalService);
    });

    it('reads the bytes undecoded, with the object\'s ETag', async () => {
        const bytes = new Uint8Array([0xFF, 0xFE, 0x68, 0x00]);
        answering(async () => ({ Body: { transformToByteArray: async () => bytes }, ETag: '"e1"' }));

        const file = await firstValueFrom(service.getObjectFile(scope, 'a.txt'));

        expect(Array.from(file.bytes)).toEqual(Array.from(bytes));
        expect(file.etag).toBe('"e1"');
    });

    it('saves only over the revision it read, and reports the new one', async () => {
        answering(async () => ({ ETag: '"e2"', Size: 2 }));

        const written = await firstValueFrom(service.saveObject(scope, 'a.txt', new Blob(['hi']), 'txt', '"e1"'));

        expect(sent[0].IfMatch).toBe('"e1"');
        expect(written.etag).toBe('"e2"');
    });

    it('sends no condition without a revision', async () => {
        answering(async () => ({}));

        await firstValueFrom(service.saveObject(scope, 'a.txt', 'hi', 'txt'));

        expect('IfMatch' in sent[0]).toBe(false);
    });

    it('reports a 412, and a concurrent conditional write, as a conflict', async () => {
        for (const refusal of [sdkError('PreconditionFailed', 412), sdkError('ConditionalRequestConflict', 409)]) {
            answering(async () => { throw refusal; });
            await expect(firstValueFrom(service.saveObject(scope, 'a.txt', 'hi', 'txt', '"e1"'))).rejects.toEqual(expect.any(WriteConflict));
        }
    });

    // A provider that does not implement conditional writes: the save the user asked for
    // still happens, unconditionally, as every save did before.
    it('saves without the condition where the provider refuses it as not implemented', async () => {
        answering(async () => { throw sdkError('NotImplemented', 501); }, async () => ({ ETag: '"e2"' }));

        const written = await firstValueFrom(service.saveObject(scope, 'a.txt', 'hi', 'txt', '"e1"'));

        expect(sent.length).toBe(2);
        expect(sent[0].IfMatch).toBe('"e1"');
        expect('IfMatch' in sent[1]).toBe(false);
        expect(written.etag).toBe('"e2"');
    });

    it('does not retry any other failure', async () => {
        answering(async () => { throw sdkError('AccessDenied', 403); });

        await expect(firstValueFrom(service.saveObject(scope, 'a.txt', 'hi', 'txt', '"e1"'))).rejects.toEqual(expect.objectContaining({ name: 'AccessDenied' }));
        expect(sent.length).toBe(1);
    });
});

describe('S3LocalService version history', () => {
    let service: S3LocalService;
    let clients: MockedObject<S3ClientService>;
    const sent: any[] = [];

    const scope = { connectionId: 'c1', rootId: 'bucket' } as any;
    const sdkError = (name: string, status: number) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });

    /** Answers each command by its type; `heads` by version id, `current` for the HEAD without one. */
    function bucket(answers: { list?: any; versioning?: () => Promise<any>; heads?: Record<string, any>; current?: () => Promise<any>;
                               copy?: () => Promise<any>; complete?: (command: any) => Promise<any> }) {
        clients.getS3Client.mockResolvedValue(fakeS3Client(async (command: any) => {
            sent.push(command);
            if (command instanceof ListObjectVersionsCommand) { return answers.list; }
            if (command instanceof GetBucketVersioningCommand) { return answers.versioning(); }
            if (command instanceof HeadObjectCommand) {
                return command.input.VersionId ? answers.heads[command.input.VersionId] : answers.current();
            }
            if (command instanceof CopyObjectCommand) { return answers.copy ? answers.copy() : { VersionId: 'v4', CopyObjectResult: { ETag: '"e4"' } }; }
            if (command instanceof CreateMultipartUploadCommand) { return { UploadId: 'u1' }; }
            if (command instanceof UploadPartCopyCommand) { return { CopyPartResult: { ETag: `"p${command.input.PartNumber}"` } }; }
            if (command instanceof CompleteMultipartUploadCommand) {
                return answers.complete ? answers.complete(command) : { VersionId: 'v4', ETag: '"e4-2"' };
            }
            if (command instanceof AbortMultipartUploadCommand) { return {}; }
            throw new Error('unexpected command');
        }));
    }

    beforeEach(() => {
        sent.length = 0;
        clients = spyObj<S3ClientService>('S3ClientService', ['getS3Client', 'createS3Client']);
        const creds = spyObj<CredentialsStorageService>('CredentialsStorageService', ['getS3', 'put', 'remove', 'getAll']);
        creds.getS3.mockResolvedValue({ connectionId: 'c1', serviceEndpoint: 'https://s3.example.com' } as any);
        TestBed.configureTestingModule({
            providers: [
                S3LocalService,
                ...exposureDeps(),
                { provide: S3ClientService, useValue: clients },
                { provide: CredentialsStorageService, useValue: creds },
            ]
        });
        service = TestBed.inject(S3LocalService);
    });

    it('lists one key\'s history newest first, leaving out a longer key and ending there', async () => {
        bucket({ list: {
            Versions: [
                { Key: 'a.txt', VersionId: 'v1', LastModified: new Date('2026-12-20T10:00:00Z'), Size: 1 },
                { Key: 'a.txt', VersionId: 'v2', IsLatest: true, LastModified: new Date('2026-12-21T10:00:00Z'), Size: 2 },
                { Key: 'a.txt.bak', VersionId: 'b1', IsLatest: true, LastModified: new Date('2026-12-21T10:00:00Z') },
            ],
            IsTruncated: true, NextKeyMarker: 'a.txt.bak', NextVersionIdMarker: 'b1',
        } });

        const page = await firstValueFrom(service.listObjectVersions(scope, 'a.txt'));

        expect(page.versions.map(version => version.versionId)).toEqual(['v2', 'v1']);
        expect(page.next).toBeUndefined();
        expect(sent[0].input).toEqual(expect.objectContaining({ Bucket: 'bucket', Prefix: 'a.txt' }));
    });

    it('reads a provider without versioning as NOT_SUPPORTED, not a failure', async () => {
        bucket({ versioning: () => Promise.reject(sdkError('NotImplemented', 501)) });

        expect(await firstValueFrom(service.getBucketVersioning(scope))).toBe('NOT_SUPPORTED');
    });

    describe('undelete', () => {
        const at = (minute: number) => new Date(`2026-12-21T10:${String(minute).padStart(2, '0')}:00Z`);
        /** The key's entries newest first; a removed marker leaves them, and `saved` arrives once one is removed. */
        function history(entries: { id: string; marker: boolean; minute: number }[], saved?: { id: string; minute: number }) {
            const live = [...entries];
            const deletes: string[] = [];
            clients.getS3Client.mockResolvedValue(fakeS3Client(async (command: any) => {
                if (command instanceof DeleteObjectCommand) {
                    deletes.push(command.input.VersionId);
                    live.splice(live.findIndex(entry => entry.id === command.input.VersionId), 1);
                    if (saved) { live.unshift({ ...saved, marker: false }); saved = undefined; }
                    return {};
                }
                if (command instanceof ListObjectVersionsCommand) {
                    const shown = command.input.MaxKeys === 1 ? live.slice(0, 1) : live;
                    const row = (entry: typeof live[number]) => ({ Key: 'a.txt', VersionId: entry.id, IsLatest: entry === live[0], LastModified: at(entry.minute) });
                    return { Versions: shown.filter(entry => !entry.marker).map(row), DeleteMarkers: shown.filter(entry => entry.marker).map(row) };
                }
                throw new Error('unexpected command');
            }));
            return deletes;
        }

        it('removes stacked markers newest first, checking each is still the newest', async () => {
            const deletes = history([{ id: 'm2', marker: true, minute: 3 }, { id: 'm1', marker: true, minute: 2 }, { id: 'v1', marker: false, minute: 1 }]);

            const result = await firstValueFrom(service.undelete(scope, { keys: ['a.txt'] }));

            expect(deletes).toEqual(['m2', 'm1']);
            expect(result.restored).toEqual(['a.txt']);
        });

        it('stops when a save lands on top, and counts the file restored once a marker is gone', async () => {
            const deletes = history([{ id: 'm2', marker: true, minute: 3 }, { id: 'm1', marker: true, minute: 2 }, { id: 'v1', marker: false, minute: 1 }],
                { id: 'v9', minute: 4 });

            const result = await firstValueFrom(service.undelete(scope, { keys: ['a.txt'] }));

            expect(deletes).toEqual(['m2']);
            expect(result.restored).toEqual(['a.txt']);
        });
    });

    it('reads MFA delete into the facts, since a version delete then needs a code', async () => {
        bucket({ versioning: async () => ({ Status: 'Enabled', MFADelete: 'Enabled' }) });
        expect(await firstValueFrom(service.getBucketVersioningFacts(scope)))
            .toEqual({ status: 'ON', canChange: false, deletedFiles: true, mfaDelete: true });

        bucket({ versioning: async () => ({ Status: 'Enabled', MFADelete: 'Disabled' }) });
        expect((await firstValueFrom(service.getBucketVersioningFacts(scope))).mfaDelete).toBeUndefined();
    });

    it('restores by copying the version on top, in its own storage class and pinned to the current file', async () => {
        bucket({
            heads: { v1: { ContentLength: 3, StorageClass: 'STANDARD_IA', ETag: '"e1"' } },
            current: async () => ({ VersionId: 'v3', ETag: '"e3"' }),
        });

        const restored = await firstValueFrom(service.restoreVersion(scope, { key: 'dir/a b.txt', versionId: 'v1' },
            { versionId: 'v3', etag: '"e3"' }));

        const copy = sent.find(command => command instanceof CopyObjectCommand);
        expect(copy.input).toEqual(expect.objectContaining({
            Bucket: 'bucket', Key: 'dir/a b.txt', CopySource: 'bucket/dir/a%20b.txt?versionId=v1',
            StorageClass: 'STANDARD_IA', IfMatch: '"e3"',
        }));
        expect(restored).toEqual(expect.objectContaining({ versionId: 'v4', restoredFromVersionId: 'v1', replacedVersionId: 'v3' }));
    });

    it('refuses a restore whose current version changed since it was seen, and copies nothing', async () => {
        bucket({
            heads: { v1: { ContentLength: 3 } },
            current: async () => ({ VersionId: 'v5', ETag: '"e3"' }),
        });

        await expect(firstValueFrom(service.restoreVersion(scope, { key: 'a.txt', versionId: 'v1' }, { versionId: 'v3' })))
            .rejects.toBeInstanceOf(WriteConflict);
        expect(sent.some(command => command instanceof CopyObjectCommand)).toBe(false);
    });

    it('matches a pin on the version written before versioning, whose HEAD names no version', async () => {
        bucket({
            heads: { v1: { ContentLength: 3 } },
            current: async () => ({ ETag: 'e3' }),
        });

        const restored = await firstValueFrom(service.restoreVersion(scope, { key: 'a.txt', versionId: 'v1' },
            { versionId: 'null', etag: '"e3"' }));

        expect(restored.versionId).toBe('v4');
    });

    it('restores over 5 GiB in parts: the version on each part, its storage class kept, the completion pinned', async () => {
        const size = 6 * 1024 ** 3;
        bucket({
            heads: { v1: { ContentLength: size, StorageClass: 'STANDARD_IA', ETag: '"e1"', ContentType: 'video/mp4',
                ContentDisposition: 'attachment; filename="a.mp4"', Metadata: { owner: 'me' } } },
            current: async () => ({ VersionId: 'v3', ETag: '"e3"' }),
        });

        const restored = await firstValueFrom(service.restoreVersion(scope, { key: 'a.mp4', versionId: 'v1' },
            { versionId: 'v3', etag: '"e3"' }));

        const create = sent.find(command => command instanceof CreateMultipartUploadCommand);
        expect(create.input).toEqual(expect.objectContaining({
            Bucket: 'bucket', Key: 'a.mp4', StorageClass: 'STANDARD_IA', ContentType: 'video/mp4',
            ContentDisposition: 'attachment; filename="a.mp4"', Metadata: { owner: 'me' },
        }));
        const parts = sent.filter(command => command instanceof UploadPartCopyCommand);
        expect(parts.length).toBeGreaterThan(1);
        expect(parts.every(part => part.input.CopySource === 'bucket/a.mp4?versionId=v1')).toBe(true);
        expect(sent.find(command => command instanceof CompleteMultipartUploadCommand).input.IfMatch).toBe('"e3"');
        // What the completion wrote, not what a later HEAD sees.
        expect(restored).toEqual(expect.objectContaining({ versionId: 'v4', etag: '"e4-2"', replacedVersionId: 'v3' }));
        expect(sent.filter(command => command instanceof HeadObjectCommand)).toHaveLength(2);
    });

    it('refuses a restore in parts whose completion lost its pin, and aborts the upload', async () => {
        bucket({
            heads: { v1: { ContentLength: 6 * 1024 ** 3, ETag: '"e1"' } },
            current: async () => ({ VersionId: 'v3', ETag: '"e3"' }),
            complete: () => Promise.reject(sdkError('PreconditionFailed', 412)),
        });

        await expect(firstValueFrom(service.restoreVersion(scope, { key: 'a.mp4', versionId: 'v1' }, { versionId: 'v3', etag: '"e3"' })))
            .rejects.toBeInstanceOf(WriteConflict);
        expect(sent.some(command => command instanceof AbortMultipartUploadCommand)).toBe(true);
    });

    it('completes a restore in parts without If-Match on a provider that has none, the HEAD having checked it', async () => {
        bucket({
            heads: { v1: { ContentLength: 6 * 1024 ** 3, ETag: '"e1"' } },
            current: async () => ({ VersionId: 'v3', ETag: '"e3"' }),
            complete: async command => {
                if (command.input.IfMatch) { throw sdkError('NotImplemented', 501); }
                return { VersionId: 'v4', ETag: '"e4-2"' };
            },
        });

        const restored = await firstValueFrom(service.restoreVersion(scope, { key: 'a.mp4', versionId: 'v1' }, { versionId: 'v3', etag: '"e3"' }));

        expect(restored.versionId).toBe('v4');
        expect(sent.filter(command => command instanceof CompleteMultipartUploadCommand)).toHaveLength(2);
    });

    it('restores a deleted file, which has no current version to pin', async () => {
        bucket({
            heads: { v1: { ContentLength: 3 } },
            current: () => Promise.reject(sdkError('NotFound', 404)),
        });

        const restored = await firstValueFrom(service.restoreVersion(scope, { key: 'a.txt', versionId: 'v1' }));

        expect(restored.replacedVersionId).toBeUndefined();
    });

    // A suspended bucket's copy writes the "null" version over the "null" current: nothing to put back.
    it('names nothing to undo to when the copy overwrote the "null" version', async () => {
        bucket({
            heads: { v1: { ContentLength: 3 } },
            current: async () => ({ ETag: '"e3"' }),
            copy: async () => ({ CopyObjectResult: { ETag: '"e4"' } }),
        });

        const restored = await firstValueFrom(service.restoreVersion(scope, { key: 'a.txt', versionId: 'v1' }, { versionId: 'null', etag: '"e3"' }));

        expect(restored.replacedVersionId).toBeUndefined();
    });

    // Versioning again, the copy makes a new version and the "null" current stays in the history.
    it('can undo to a "null" version the copy kept', async () => {
        bucket({
            heads: { v1: { ContentLength: 3 } },
            current: async () => ({ ETag: '"e3"' }),
        });

        const restored = await firstValueFrom(service.restoreVersion(scope, { key: 'a.txt', versionId: 'v1' }, { versionId: 'null', etag: '"e3"' }));

        expect(restored.replacedVersionId).toBe('null');
    });

    it('restores a deleted file pinned to the delete marker the history showed', async () => {
        bucket({
            heads: { v1: { ContentLength: 3 } },
            current: () => Promise.reject(sdkError('NotFound', 404)),
            list: { DeleteMarkers: [{ Key: 'a.txt', VersionId: 'm9', IsLatest: true }] },
        });

        const restored = await firstValueFrom(service.restoreVersion(scope, { key: 'a.txt', versionId: 'v1' }, { versionId: 'm9' }));

        expect(restored.versionId).toBe('v4');
        expect(sent.find(command => command instanceof ListObjectVersionsCommand).input)
            .toEqual(expect.objectContaining({ Prefix: 'a.txt', MaxKeys: 1 }));
    });

    // Made again since the dialog read it: the restore must not overwrite the new file.
    it('refuses a restore pinned to a delete marker once the file exists again', async () => {
        bucket({
            heads: { v1: { ContentLength: 3 } },
            current: async () => ({ VersionId: 'v7', ETag: '"e7"' }),
        });

        await expect(firstValueFrom(service.restoreVersion(scope, { key: 'a.txt', versionId: 'v1' }, { versionId: 'm9' })))
            .rejects.toBeInstanceOf(WriteConflict);
        expect(sent.some(command => command instanceof CopyObjectCommand)).toBe(false);
    });
});

describe('S3LocalService.readRange', () => {
    let service: S3LocalService;
    let clients: MockedObject<S3ClientService>;
    let creds: MockedObject<CredentialsStorageService>;

    const scope = { connectionId: 'c1', rootId: 'bucket' } as any;

    beforeEach(() => {
        clients = spyObj<S3ClientService>('S3ClientService', ['getS3Client', 'createS3Client']);
        creds = spyObj<CredentialsStorageService>('CredentialsStorageService', ['getS3', 'put', 'remove', 'getAll']);
        creds.getS3.mockResolvedValue({ connectionId: 'c1', serviceEndpoint: 'https://s3.example.com' } as any);

        TestBed.configureTestingModule({
            providers: [
                S3LocalService,
                ...exposureDeps(),
                { provide: S3ClientService, useValue: clients },
                { provide: CredentialsStorageService, useValue: creds },
            ]
        });
        service = TestBed.inject(S3LocalService);
    });

    // The backend relay reads its parts over a presigned URL with an inclusive-end Range and an
    // If-Match. A part read from this side has to ask for exactly the same bytes of exactly the
    // same object, or the assembled result is silently wrong.
    it('asks for the range the pipeline means, and pins the object it reads', async () => {
        let sent: any;
        clients.getS3Client.mockResolvedValue(fakeS3Client(async (cmd: any) => {
            sent = cmd.input;
            return { Body: streamedBody(new Uint8Array(16)) };
        }));

        const part = await firstValueFrom(service.readRange(scope, 'k.bin', { partNumber: 1, start: 0, end: 16 }, '"etag-1"'));

        expect(sent.Range).toBe('bytes=0-15');
        expect(sent.IfMatch).toBe('"etag-1"');
        expect(part.size).toBe(16);
    });

    // A Blob, never bytes: see readToBlob for the measurement.
    it('hands the part over as a Blob of the bytes it read, in the order they came', async () => {
        const bytes = new Uint8Array(Array.from({ length: 16 }, (_, i) => i));
        clients.getS3Client.mockResolvedValue(fakeS3Client(async () => ({ Body: streamedBody(bytes, 4) })));

        const part = await firstValueFrom(service.readRange(scope, 'k.bin', { partNumber: 1, start: 0, end: 16 }, '"etag-1"'));

        expect(part instanceof Blob).toBe(true);
        expect([...new Uint8Array(await part.arrayBuffer())]).toEqual([...bytes]);
    });

    // The abort that makes Stop work also fires when the observable completes, so a body read
    // after that point is reading from a request that has just been cancelled.
    it('reads the body before it lets go of the request', async () => {
        clients.getS3Client.mockResolvedValue(fakeS3Client(async (_cmd: any, opts: any) => ({
            // A real body arrives over several turns, which is when the abort lands.
            Body: streamedBody(new Uint8Array(16), 4, () => {
                if (opts?.abortSignal?.aborted) {
                    throw new Error('BodyStreamBuffer was aborted');
                }
            }),
        })));

        const part = await firstValueFrom(service.readRange(scope, 'k.bin', { partNumber: 1, start: 0, end: 16 }, '"etag-1"'));

        expect(part.size).toBe(16);
    });

    // An endpoint that ignores Range answers 200 with the whole object. Assembled, every part
    // would be the whole file, and nothing would have errored.
    it('refuses a part that is not the size it asked for', async () => {
        clients.getS3Client.mockResolvedValue(fakeS3Client(async () => ({ Body: streamedBody(new Uint8Array(4096)) })));

        await expect(firstValueFrom(service.readRange(scope, 'k.bin', { partNumber: 1, start: 0, end: 16 }, '"etag-1"'))).rejects.toThrowError(/16 bytes/);
    });

    it('says the source changed when the object no longer matches', async () => {
        clients.getS3Client.mockResolvedValue(fakeS3Client(async () => { throw { $metadata: { httpStatusCode: 412 } }; }));

        await expect(firstValueFrom(service.readRange(scope, 'k.bin', { partNumber: 1, start: 0, end: 16 }, '"etag-1"'))).rejects.toThrowError(SourceChangedError);
    });
});

describe('S3LocalService unfinished uploads', () => {
    let service: S3LocalService;
    let clients: MockedObject<S3ClientService>;
    let sent: any[];

    const descriptor = { connectionId: 'conn-1', rootId: 'media' } as any;
    const scoped = { connectionId: 'conn-1', rootId: 'media', rootPrefix: 'team/' } as any;
    const at = (iso: string) => new Date(iso);

    function answering(handler: (command: any) => any): void {
        clients.getS3Client.mockResolvedValue(fakeS3Client(async (command: any) => {
            sent.push(command);
            // Page 2 lands on a macrotask, as a real response does.
            await new Promise(resolve => setTimeout(resolve));
            return handler(command);
        }));
    }

    beforeEach(() => {
        sent = [];
        clients = spyObj<S3ClientService>('S3ClientService', ['getS3Client', 'createS3Client']);
        const creds = spyObj<CredentialsStorageService>('CredentialsStorageService', ['getS3', 'put', 'remove', 'getAll']);
        creds.getS3.mockResolvedValue({ connectionId: 'conn-1', serviceEndpoint: 'https://s3.example.com' } as any);
        TestBed.configureTestingModule({
            providers: [
                S3LocalService,
                ...exposureDeps(),
                { provide: S3ClientService, useValue: clients },
                { provide: CredentialsStorageService, useValue: creds },
            ]
        });
        service = TestBed.inject(S3LocalService);
    });

    describe('listUnfinishedUploads', () => {
        it('drains two pages through both markers into one emission', async () => {
            answering((command: any) => command.input.KeyMarker
                ? { Uploads: [{ Key: 'b.bin', UploadId: 'u2', Initiated: at('2026-09-01T00:00:00Z') }] }
                : {
                    Uploads: [{ Key: 'a.bin', UploadId: 'u1', Initiated: at('2026-09-02T00:00:00Z'), StorageClass: 'STANDARD',
                            Initiator: { DisplayName: 'alex' } }],
                    IsTruncated: true, NextKeyMarker: 'a.bin', NextUploadIdMarker: 'u1',
                });
            let emissions = 0;

            const uploads = await lastValueFrom(service.listUnfinishedUploads(descriptor).pipe(tap(() => emissions++)));

            expect(emissions).toBe(1);
            expect(uploads).toEqual([
                { bucket: 'media', key: 'a.bin', uploadId: 'u1', initiated: '2026-09-02T00:00:00.000Z', storageClass: 'STANDARD', initiator: 'alex' },
                { bucket: 'media', key: 'b.bin', uploadId: 'u2', initiated: '2026-09-01T00:00:00.000Z', storageClass: undefined, initiator: undefined },
            ]);
            const lists = sent.filter(c => c instanceof ListMultipartUploadsCommand);
            expect(lists.length).toBe(2);
            expect(lists[1].input.KeyMarker).toBe('a.bin');
            expect(lists[1].input.UploadIdMarker).toBe('u1');
        });

        it('lists under the root prefix of a scoped connection and no prefix otherwise', async () => {
            answering(() => ({ Uploads: [] }));

            await lastValueFrom(service.listUnfinishedUploads(scoped));
            await lastValueFrom(service.listUnfinishedUploads(descriptor));

            expect(sent[0].input.Prefix).toBe('team/');
            expect(sent[1].input.Prefix).toBeUndefined();
        });

        it('leaves the date empty when the provider sends none, so the upload reads as new', async () => {
            answering(() => ({ Uploads: [{ Key: 'undated.bin', UploadId: 'u3' }] }));

            const uploads = await lastValueFrom(service.listUnfinishedUploads(descriptor));

            expect(uploads[0].initiated).toBe('');
        });

        it('emits an empty array for a bucket with nothing in progress', async () => {
            answering(() => ({}));

            expect(await lastValueFrom(service.listUnfinishedUploads(descriptor))).toEqual([]);
        });
    });

    describe('measureUnfinishedUpload', () => {
        it('sums part sizes across pages and keeps the newest part time', async () => {
            answering((command: any) => command.input.PartNumberMarker === '2'
                ? { Parts: [{ PartNumber: 3, Size: 5, LastModified: at('2026-09-03T00:00:00Z') }] }
                : { Parts: [{ PartNumber: 1, Size: 10, LastModified: at('2026-09-01T00:00:00Z') },
                        { PartNumber: 2, Size: 10, LastModified: at('2026-09-02T00:00:00Z') }],
                    IsTruncated: true, NextPartNumberMarker: '2' });

            const parts = await lastValueFrom(service.measureUnfinishedUpload(descriptor, 'a.bin', 'u1'));

            expect(parts).toEqual({ partCount: 3, bytes: 25, lastPartAt: '2026-09-03T00:00:00.000Z' });
            const listed = sent.filter(c => c instanceof ListPartsCommand);
            expect(listed[0].input.UploadId).toBe('u1');
            expect(listed[1].input.PartNumberMarker).toBe('2');
        });

        it('reports zero parts with no time when nothing has landed', async () => {
            answering(() => ({ Parts: [] }));

            expect(await lastValueFrom(service.measureUnfinishedUpload(descriptor, 'a.bin', 'u1')))
                .toEqual({ partCount: 0, bytes: 0, lastPartAt: undefined });
        });
    });

    describe('abortMultipartUpload', () => {
        it('sends the abort with bucket, key and upload id', async () => {
            answering(() => ({}));

            await lastValueFrom(service.abortMultipartUpload(descriptor, 'a.bin', 'u1'), { defaultValue: undefined });

            const abort = sent.find(c => c instanceof AbortMultipartUploadCommand);
            expect(abort.input).toEqual({ Bucket: 'media', Key: 'a.bin', UploadId: 'u1' });
        });

        it('treats NoSuchUpload as done', async () => {
            answering(() => { throw Object.assign(new Error('gone'), { name: 'NoSuchUpload' }); });

            await expect(lastValueFrom(service.abortMultipartUpload(descriptor, 'a.bin', 'u1'), { defaultValue: undefined })).resolves.not.toThrow();
        });

        it('lets any other refusal through', async () => {
            answering(() => { throw Object.assign(new Error('no'), { name: 'AccessDenied' }); });

            await expect(lastValueFrom(service.abortMultipartUpload(descriptor, 'a.bin', 'u1'))).rejects.toThrowError('no');
        });
    });
});

// Two unsigned questions per bucket: can a stranger list it, and can a stranger read one real
// object out of it. Everything here that is not an answer from the bucket is a reading with a
// reason — the one thing that must never happen is a probe that did not complete, or a URL that
// was never a bucket, reading as `private` or as `public`.
describe('S3LocalService.checkExposure', () => {
    let service: S3LocalService;
    let clients: MockedObject<S3ClientService>;
    let probe: ProbeStub;
    let cache: MockedObject<BucketRegionCacheService>;
    let sent: any[];
    let connection: any;

    const descriptor = { connectionId: 'conn-1', rootId: 'media' } as any;
    const scoped = { connectionId: 'conn-1', rootId: 'media', rootPrefix: 'team/' } as any;

    /** A bucket holding one real object under two folder markers. */
    const oneRealObject = {
        Contents: [
            { Key: 'team/', Size: 0 },
            { Key: 'team/photos/', Size: 0 },
            { Key: 'team/report.pdf', Size: 12345, ETag: '"abc123"' },
        ],
    };

    /** The key-selection listing answers `answer`, over a response carrying `headers`. The stub
     *  runs the middleware the service installs, because captureResponseHeaders is the only way
     *  x-amz-bucket-region reaches the caller. */
    function listingAnswers(answer: (command: any) => Promise<any>, headers: Record<string, string> = {}): void {
        const middleware: any[] = [];
        clients.createS3Client.mockReturnValue({
            middlewareStack: { add: (mw: any) => middleware.push(mw) },
            send: async (command: any) => {
                sent.push(command);
                const terminal = async () => ({ response: { headers }, output: await answer(command) });
                const handler = middleware.reduce((next, mw) => mw(next), terminal);
                return (await handler({ input: command })).output;
            },
        } as any);
    }

    function probeAnswers(listing: ProbeAnswer, object: ProbeAnswer): void {
        probe.get.mockImplementation(async (url: string) => url.includes('list-type=2') ? listing : object);
    }

    const probedUrls = (): string[] => vi.mocked(probe.get).mock.calls.map(call => call[0]);
    const listingProbes = (): string[] => probedUrls().filter(url => url.includes('list-type=2'));
    const objectProbes = (): string[] => probedUrls().filter(url => !url.includes('list-type=2'));

    beforeEach(() => {
        sent = [];
        connection = {
            connectionId: 'conn-1', accessKey: 'AK', secretKey: 'SK',
            serviceEndpoint: 'https://s3.example.com', region: 'us-east-1', pathStyle: false,
        };
        clients = spyObj<S3ClientService>('S3ClientService', ['getS3Client', 'createS3Client', 'resolveCredentials', 'correctingClient', 'signingClient']);
        withRealRegionClients(clients);
        clients.resolveCredentials.mockImplementation(async (c: any) => ({ accessKey: c.accessKey, secretKey: c.secretKey }));
        const creds = spyObj<CredentialsStorageService>('CredentialsStorageService', ['getS3', 'put', 'remove', 'getAll']);
        creds.getS3.mockImplementation(async () => connection);
        probe = probeStub();
        cache = regionCacheStub();

        TestBed.configureTestingModule({
            providers: [
                S3LocalService,
                ...exposureDeps(probe, cache),
                { provide: S3ClientService, useValue: clients },
                { provide: CredentialsStorageService, useValue: creds },
            ]
        });
        service = TestBed.inject(S3LocalService);
        listingAnswers(async () => oneRealObject);
    });

    // A later connection choice, or a deleted connection, unsubscribes the running check
    // (S3ConnectionsComponent, MaintenanceComponent) — the SDK listing and both anonymous
    // probes must stop then, not run to completion for an answer nothing will read.
    it('aborts the SDK listing and both probes when the subscriber unsubscribes', async () => {
        let capturedSignal: AbortSignal | undefined;
        clients.createS3Client.mockReturnValue({
            middlewareStack: { add: () => undefined },
            send: (command: any, options?: any) => {
                sent.push(command);
                capturedSignal = options?.abortSignal;
                return new Promise(() => undefined); // never settles on its own
            },
        } as any);

        const subscription = service.checkExposure(descriptor).subscribe();
        await new Promise(resolve => setTimeout(resolve, 0)); // let the chain reach the send

        expect(capturedSignal?.aborted).toBe(false);

        subscription.unsubscribe();

        expect(capturedSignal?.aborted).toBe(true);
    });

    it('threads the same signal into both anonymous probes', async () => {
        let capturedSignal: AbortSignal | undefined;
        probe.get.mockImplementation((_url: string, _headers, signal?: AbortSignal) => {
            capturedSignal = signal;
            return new Promise(() => undefined); // never settles on its own
        });

        const subscription = service.checkExposure(descriptor).subscribe();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(capturedSignal).toBeInstanceOf(AbortSignal);
        expect(capturedSignal?.aborted).toBe(false);

        subscription.unsubscribe();

        expect(capturedSignal?.aborted).toBe(true);
    });

    describe('choosing a key', () => {
        it('probes the first key that is not a folder marker, corroborated by its listed size', async () => {
            probeAnswers({ status: 403 }, { status: 206, contentRange: 'bytes 0-0/12345' });

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(objectProbes()).toEqual(['https://media.s3.example.com:443/team/report.pdf']);
            expect(exposure.probedKey).toBe('team/report.pdf');
            expect(exposure.objects).toBe('public');
            expect(exposure.listing).toBe('private');
            expect(Number.isNaN(Date.parse(exposure.checkedAt))).toBe(false);
        });

        it('asks for one byte, and takes the listed ETag as corroboration', async () => {
            probeAnswers({ status: 200, contentType: 'application/xml' }, { status: 200, etag: 'W/"abc123"' });

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(vi.mocked(probe.get).mock.lastCall[1]).toEqual({ Range: 'bytes=0-0' });
            expect(exposure.listing).toBe('public');
            expect(exposure.objects).toBe('public');
        });

        it('asks for ten keys under the scope root', async () => {
            await firstValueFrom(service.checkExposure(scoped));

            expect(sent.length).toBe(1);
            expect(sent[0].input).toEqual(expect.objectContaining({ Bucket: 'media', Prefix: 'team/', MaxKeys: 10 }));
        });

        it('lists with the credentials the connection resolves, so an assume-role connection can choose a key', async () => {
            clients.resolveCredentials.mockResolvedValue({ accessKey: 'ASIA', secretKey: 'temp', sessionToken: 'tok' } as any);

            await firstValueFrom(service.checkExposure(descriptor));

            expect(clients.createS3Client)
                .toHaveBeenCalledWith('ASIA', 'temp', 'https://s3.example.com', 'us-east-1', false, 0, 'tok');
        });

        // fetch resolves dot segments away, so '..' would probe the bucket root and 'a/../../x'
        // would probe '/x' — and the answer would be reported against a key nobody asked about.
        it('steps past a key with a dot path segment', async () => {
            listingAnswers(async () => ({ Contents: [
                    { Key: '..', Size: 1, ETag: '"a"' },
                    { Key: 'a/../../x', Size: 2, ETag: '"b"' },
                    { Key: 'a/./b', Size: 3, ETag: '"c"' },
                    { Key: 'real.bin', Size: 4, ETag: '"d"' },
                ] }));

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(exposure.probedKey).toBe('real.bin');
            expect(objectProbes()).toEqual(['https://media.s3.example.com:443/real.bin']);
        });

        // A zero-byte marker like '.keep' answers 416 to a ranged GET, which reads unknown/status
        // — silently hiding a bucket that is not listable but does serve its real objects.
        it('prefers a later key with a positive size over an earlier zero-byte one', async () => {
            listingAnswers(async () => ({ Contents: [
                    { Key: '.keep', Size: 0, ETag: '"empty"' },
                    { Key: 'team/report.pdf', Size: 12345, ETag: '"abc123"' },
                ] }));
            probeAnswers({ status: 403 }, { status: 206, contentRange: 'bytes 0-0/12345' });

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(exposure.probedKey).toBe('team/report.pdf');
            expect(objectProbes()).toEqual(['https://media.s3.example.com:443/team/report.pdf']);
            expect(exposure.objects).toBe('public');
        });

        it('still probes the first probable key when every candidate is zero-byte, corroborating by size', async () => {
            listingAnswers(async () => ({ Contents: [
                    { Key: '.keep', Size: 0 },
                    { Key: 'other.keep', Size: 0 },
                ] }));
            probeAnswers({ status: 403 }, { status: 206, contentRange: 'bytes 0-0/0' });

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(exposure.probedKey).toBe('.keep');
            expect(exposure.objects).toBe('public');
        });

        it('excludes folder markers and dot-segment keys ahead of the size preference', async () => {
            listingAnswers(async () => ({ Contents: [
                    { Key: 'team/', Size: 0 },
                    { Key: '..', Size: 999, ETag: '"x"' },
                    { Key: 'a/../../x', Size: 999, ETag: '"y"' },
                    { Key: '.keep', Size: 0, ETag: '"z"' },
                ] }));

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            // The two dot-segment keys carry the larger size, but they are structurally excluded
            // before size is ever consulted, so the zero-byte survivor is what gets probed.
            expect(exposure.probedKey).toBe('.keep');
        });

        it('reads a bucket of nothing but dot-segment keys as empty rather than probing the root', async () => {
            listingAnswers(async () => ({ Contents: [{ Key: '..', Size: 1 }, { Key: 'a/../b', Size: 2 }] }));
            probeAnswers({ status: 403 }, { status: 200 });

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(exposure.objectsReason).toBe('empty');
            expect(exposure.probedKey).toBeUndefined();
            expect(objectProbes()).toEqual([]);
        });

        it('reads an empty bucket as empty, and still asks whether a stranger can list it', async () => {
            listingAnswers(async () => ({ Contents: [] }));
            probeAnswers({ status: 403 }, { status: 200 });

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(exposure.objects).toBe('unknown');
            expect(exposure.objectsReason).toBe('empty');
            expect(exposure.probedKey).toBeUndefined();
            expect(exposure.listing).toBe('private');
            expect(listingProbes().length).toBe(1);
            expect(objectProbes()).toEqual([]);
        });

        it('reads a page of ten folder markers as empty — the deliberately conservative gap', async () => {
            listingAnswers(async () => ({ Contents: Array.from({ length: 10 }, (_, i) => ({ Key: `d${i}/`, Size: 0 })) }));
            probeAnswers({ status: 403 }, { status: 200 });

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(exposure.objectsReason).toBe('empty');
            expect(objectProbes()).toEqual([]);
        });

        it('leaves objects empty when the authenticated listing is denied, and still probes the listing', async () => {
            listingAnswers(() => Promise.reject(Object.assign(new Error('denied'), { name: 'AccessDenied' })));
            probeAnswers({ status: 200, contentType: 'application/xml' }, { status: 200 });

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(exposure.objectsReason).toBe('empty');
            expect(exposure.listing).toBe('public');
            expect(listingProbes().length).toBe(1);
        });
    });

    describe('resolving the region, and refusing to guess', () => {
        beforeEach(() => { connection.serviceEndpoint = ''; }); // a bare-AWS connection

        it('builds the AWS regional host from the warm cache', async () => {
            cache.get.mockResolvedValue('eu-west-2');

            await firstValueFrom(service.checkExposure(descriptor));

            expect(cache.get).toHaveBeenCalledWith('conn-1', 'media');
            expect(listingProbes()).toEqual(['https://media.s3.eu-west-2.amazonaws.com?list-type=2&max-keys=1']);
        });

        // A cn-* bucket is served only under amazonaws.com.cn; probing the commercial host asks
        // a machine that is not the user's, which can only ever read 'could not check'.
        it('probes a China-region bucket under its own partition host', async () => {
            cache.get.mockResolvedValue('cn-north-1');

            await firstValueFrom(service.checkExposure(descriptor));

            expect(listingProbes()).toEqual(['https://media.s3.cn-north-1.amazonaws.com.cn?list-type=2&max-keys=1']);
        });

        it('probes a GovCloud bucket at its own regional host', async () => {
            cache.get.mockResolvedValue('us-gov-west-1');

            await firstValueFrom(service.checkExposure(descriptor));

            expect(listingProbes()).toEqual(['https://media.s3.us-gov-west-1.amazonaws.com?list-type=2&max-keys=1']);
        });

        it('reads the region off the key-selection listing when the cache is cold', async () => {
            listingAnswers(async () => oneRealObject, { 'x-amz-bucket-region': 'ap-south-1' });

            await firstValueFrom(service.checkExposure(descriptor));

            expect(listingProbes()).toEqual(['https://media.s3.ap-south-1.amazonaws.com?list-type=2&max-keys=1']);
        });

        // resolveBucketRegion persists us-east-1 whenever GetBucketLocation is denied, so a warm
        // cache can hold a guess while the response that just arrived holds the truth.
        it('prefers the region the listing just named over a cached guess, and caches it', async () => {
            cache.get.mockResolvedValue('us-east-1');
            listingAnswers(async () => oneRealObject, { 'x-amz-bucket-region': 'eu-west-2' });

            await firstValueFrom(service.checkExposure(descriptor));

            expect(listingProbes()).toEqual(['https://media.s3.eu-west-2.amazonaws.com?list-type=2&max-keys=1']);
            expect(cache.set).toHaveBeenCalledWith('conn-1', 'media', 'eu-west-2');
        });

        // The cache is shared with S3ClientService.resolveBucketRegion, which reads it ahead of
        // connection.region to build the signed client for every later operation on the bucket.
        it('does not persist a region the probe itself refuses', async () => {
            listingAnswers(async () => oneRealObject, { 'x-amz-bucket-region': 'eu-west-1/../evil.com' });

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(cache.set).not.toHaveBeenCalled();
            expect(exposure.listingReason).toBe('unaddressable');
            expect(probe.get).not.toHaveBeenCalled();
        });

        it('does not persist a region a non-AWS endpoint handed back', async () => {
            // This branch builds its URL from the endpoint, so the header is a value it never used.
            connection.serviceEndpoint = 'https://s3.example.com';
            listingAnswers(async () => oneRealObject, { 'x-amz-bucket-region': 'eu-west-1' });

            await firstValueFrom(service.checkExposure(descriptor));

            expect(cache.set).not.toHaveBeenCalled();
            expect(listingProbes()).toEqual(['https://media.s3.example.com:443?list-type=2&max-keys=1']);
        });

        it('reads the region a denied listing named', async () => {
            listingAnswers(() => Promise.reject({ name: 'AccessDenied', $response: { headers: { 'X-Amz-Bucket-Region': 'us-west-1' } } }));

            await firstValueFrom(service.checkExposure(descriptor));

            expect(listingProbes()).toEqual(['https://media.s3.us-west-1.amazonaws.com?list-type=2&max-keys=1']);
        });

        // The connection's own region is deliberately not a third source: a stale one addresses a
        // host that answers a redirect the probe never follows, which reads as nothing either way.
        it('reports unaddressable, and asks nothing at all, when neither names a region', async () => {
            // The guard this stands on: an unresolved endpoint builds '', and fetch('') would
            // load the app's own page and answer 200 — a bucket reported world-readable.
            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(exposure).toEqual(expect.objectContaining({
                listing: 'unknown', listingReason: 'unaddressable',
                objects: 'unknown', objectsReason: 'unaddressable',
            }));
            expect(probe.get).not.toHaveBeenCalled();
        });
    });

    describe('an endpoint that is no request URL', () => {
        it('reports unaddressable, and asks nothing, when the endpoint builds no URL', async () => {
            connection.serviceEndpoint = 'http://127.0.0.1:4566'; // an IP cannot serve virtual-host style
            connection.pathStyle = false;

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(exposure.listingReason).toBe('unaddressable');
            expect(exposure.objectsReason).toBe('unaddressable');
            expect(probe.get).not.toHaveBeenCalled();
        });

        it('reports unaddressable, and asks nothing, when the endpoint names a protocol that is not http', async () => {
            connection.serviceEndpoint = 'ftp://files.example.com';
            connection.pathStyle = true;

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(exposure.listingReason).toBe('unaddressable');
            expect(exposure.objectsReason).toBe('unaddressable');
            expect(probe.get).not.toHaveBeenCalled();
        });
    });

    // Replacing objectVerdict with "any 200/206 is public" must not stay green: a captive
    // portal, a proxy, or a provider's error page all answer 200 for a URL they intercept.
    describe('a 200 that proves nothing', () => {
        it('reads an answer carrying no corroborating header as inconclusive', async () => {
            probeAnswers({ status: 403 }, { status: 200 });

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(exposure.objects).toBe('unknown');
            expect(exposure.objectsReason).toBe('inconclusive');
        });

        it('reads a 206 whose Content-Range names another object as inconclusive', async () => {
            // The listing recorded 12345 bytes for this key; this answer is about something else.
            probeAnswers({ status: 403 }, { status: 206, contentRange: 'bytes 0-0/999' });

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(exposure.objects).toBe('unknown');
            expect(exposure.objectsReason).toBe('inconclusive');
        });

        it('reads a 200 whose ETag is another object as inconclusive', async () => {
            probeAnswers({ status: 403 }, { status: 200, etag: '"not-the-one"' });

            const exposure = await firstValueFrom(service.checkExposure(descriptor));

            expect(exposure.objects).toBe('unknown');
            expect(exposure.objectsReason).toBe('inconclusive');
        });
    });

    // A bucket label goes straight into the host, and a listing is not obliged to hand back
    // names AWS would have allowed.
    it('reports unaddressable, and asks nothing, for a bucket name that would re-target the request', async () => {
        const exposure = await firstValueFrom(service.checkExposure({ connectionId: 'conn-1', rootId: 'evil/x' } as any));

        expect(exposure.listingReason).toBe('unaddressable');
        expect(exposure.objectsReason).toBe('unaddressable');
        expect(probe.get).not.toHaveBeenCalled();
    });

    it('percent-encodes the probed key one path segment at a time', async () => {
        // A raw '#' or '?' truncates the URL into a probe of the bucket root, which on a
        // listable bucket answers 200 — and every object in it would read as world-readable.
        listingAnswers(async () => ({ Contents: [{ Key: 'team a/what?#1 +2.bin', Size: 5, ETag: '"e"' }] }));

        await firstValueFrom(service.checkExposure(descriptor));

        expect(objectProbes()).toEqual(['https://media.s3.example.com:443/team%20a/what%3F%231%20%2B2.bin']);
    });

    // Awaiting them one after another would let a dead bucket's two independent 5-second
    // timeouts sum to ten; asking together bounds it at one timeout instead.
    it('asks the two questions together, so a dead bucket costs one timeout, not two', async () => {
        let listingSettled = false;
        probe.get.mockImplementation(async (url: string) => {
            if (url.includes('list-type=2')) {
                await new Promise(resolve => setTimeout(resolve, 5));
                listingSettled = true;
                return { status: 403 };
            }
            // Dispatched without waiting for the listing probe to settle first.
            expect(listingSettled).toBe(false);
            return { status: 403 };
        });

        await firstValueFrom(service.checkExposure(descriptor));
    });

    it('reports unsupported — with no listing and no request — on a target that cannot ask anonymously', async () => {
        probe.available = false;

        const exposure = await firstValueFrom(service.checkExposure(descriptor));

        expect(exposure).toEqual(expect.objectContaining({
            listing: 'unknown', listingReason: 'unsupported',
            objects: 'unknown', objectsReason: 'unsupported',
        }));
        expect(probe.get).not.toHaveBeenCalled();
        expect(sent).toEqual([]);
    });

    it('reads a probe that never completed as unknown, never as private', async () => {
        probeAnswers({ status: 0, failure: 'blocked' }, { status: 0, failure: 'timeout' });

        const exposure = await firstValueFrom(service.checkExposure(descriptor));

        expect(exposure.listing).toBe('unknown');
        expect(exposure.listingReason).toBe('blocked');
        expect(exposure.objects).toBe('unknown');
        expect(exposure.objectsReason).toBe('timeout');
    });

    it('emits one reading and completes', async () => {
        const readings = await lastValueFrom(service.checkExposure(descriptor).pipe(toArray()));

        expect(readings.length).toBe(1);
    });

    it('errors only for a connection that no longer exists', async () => {
        connection = undefined;

        await expect(firstValueFrom(service.checkExposure(descriptor))).rejects.toThrowError(/no longer exists/);
    });
});

describe('S3LocalService.measureBucketChunk', () => {
    let service: S3LocalService;
    let clients: MockedObject<S3ClientService>;

    const scope = { connectionId: 'c1', rootId: 'b1' } as any;

    /** Pages of ListObjectsV2 output, answered in order. */
    function pagingClient(pages: any[]): {
        client: any;
        inputs: any[];
    } {
        const inputs: any[] = [];
        let n = 0;
        return {
            inputs,
            client: fakeS3Client(async (cmd: any) => { inputs.push(cmd.input); return pages[n++]; }),
        };
    }

    beforeEach(() => {
        clients = spyObj<S3ClientService>('S3ClientService', ['getS3Client', 'createS3Client']);
        const creds = spyObj<CredentialsStorageService>('CredentialsStorageService', ['getS3', 'put', 'remove', 'getAll']);
        creds.getS3.mockResolvedValue({ connectionId: 'c1', serviceEndpoint: 'https://s3.amazonaws.com' } as any);

        TestBed.configureTestingModule({
            providers: [
                S3LocalService,
                ...exposureDeps(),
                { provide: S3ClientService, useValue: clients },
                { provide: CredentialsStorageService, useValue: creds },
            ],
        });
        service = TestBed.inject(S3LocalService);
    });

    it('sums every object under the prefix and reports the position to continue from', async () => {
        const { client, inputs } = pagingClient([
            { Contents: [{ Key: 'a', Size: 10 }, { Key: 'b/', Size: 0 }], IsTruncated: true, NextContinuationToken: 't1' },
            { Contents: [{ Key: 'b/c', Size: 5 }], IsTruncated: false },
        ]);
        clients.getS3Client.mockResolvedValue(client);

        const chunk = await firstValueFrom(service.measureBucketChunk(scope));

        expect(chunk).toEqual({ bucket: 'b1', bytes: 15, objects: 3, nextToken: undefined });
        // No delimiter: a count is asked to see everything under the prefix, folder markers
        // (the zero-byte 'b/') included.
        expect(inputs[0].Delimiter).toBeUndefined();
    });

    it('stops once CHUNK_OBJECTS objects are counted and keeps the token', async () => {
        const full = {
            Contents: Array.from({ length: CHUNK_OBJECTS }, (_, i) => ({ Key: `k${i}`, Size: 1 })),
            IsTruncated: true, NextContinuationToken: 't9',
        };
        const { client, inputs } = pagingClient([full, { Contents: [{ Key: 'never', Size: 999 }], IsTruncated: false }]);
        clients.getS3Client.mockResolvedValue(client);

        const chunk = await firstValueFrom(service.measureBucketChunk(scope));

        expect(chunk.objects).toBe(CHUNK_OBJECTS);
        expect(chunk.bytes).toBe(CHUNK_OBJECTS);
        expect(chunk.nextToken).toBe('t9');
        // The bound is a stop, not a filter: the page beyond it is never asked for.
        expect(inputs.length).toBe(1);
    });

    it('stops at the page budget even when almost nothing is in the pages', async () => {
        const empties = Array.from({ length: CHUNK_PAGES + 2 }, () => ({ Contents: [], IsTruncated: true, NextContinuationToken: 'always' }));
        const { client, inputs } = pagingClient(empties);
        clients.getS3Client.mockResolvedValue(client);

        const chunk = await firstValueFrom(service.measureBucketChunk(scope));

        expect(inputs.length).toBe(CHUNK_PAGES);
        expect(chunk.objects).toBe(0);
        expect(chunk.nextToken).toBe('always');
    });

    it('resumes from the position it is handed', async () => {
        const { client, inputs } = pagingClient([{ Contents: [{ Key: 'z', Size: 2 }], IsTruncated: false }]);
        clients.getS3Client.mockResolvedValue(client);

        await firstValueFrom(service.measureBucketChunk(scope, 'from-here'));

        expect(inputs[0].ContinuationToken).toBe('from-here');
    });

    it('counts only inside the scope prefix', async () => {
        const { client, inputs } = pagingClient([{ Contents: [], IsTruncated: false }]);
        const scoped = { connectionId: 'c1', rootId: 'b1', rootPrefix: 'team/' } as any;
        clients.getS3Client.mockResolvedValue(client);

        await firstValueFrom(service.measureBucketChunk(scoped));

        expect(inputs[0].Prefix).toBe('team/');
    });

    it('reads a missing token as the end of the listing, however few objects came back', async () => {
        const { client } = pagingClient([{ Contents: [], IsTruncated: false }]);
        clients.getS3Client.mockResolvedValue(client);

        const chunk = await firstValueFrom(service.measureBucketChunk(scope, 'tok'));

        expect(chunk.objects).toBe(0);
        expect(chunk.nextToken).toBeUndefined();
        expect(chunk.restarted).toBeUndefined();
    });

    it('starts again from the beginning when the position is refused, and says so', async () => {
        let call = 0;
        const client = fakeS3Client(async (cmd: any) => {
            call++;
            if (call === 1) {
                expect(cmd.input.ContinuationToken).toBe('stale');
                throw Object.assign(new Error('bad token'), { name: 'InvalidArgument', $metadata: { httpStatusCode: 400 } });
            }
            expect(cmd.input.ContinuationToken).toBeUndefined();
            return { Contents: [{ Key: 'a', Size: 3 }], IsTruncated: false };
        });
        clients.getS3Client.mockResolvedValue(client);

        const chunk = await firstValueFrom(service.measureBucketChunk(scope, 'stale'));

        expect(chunk).toEqual({ bucket: 'b1', bytes: 3, objects: 1, nextToken: undefined, restarted: true });
    });

    it('surfaces every other failure and never restarts on it', async () => {
        let calls = 0;
        const client = fakeS3Client(async () => {
            calls++;
            throw Object.assign(new Error('boom'), { name: 'InternalError', $metadata: { httpStatusCode: 500 } });
        });
        clients.getS3Client.mockResolvedValue(client);

        await expect(firstValueFrom(service.measureBucketChunk(scope, 'tok'))).rejects.toThrow();

        expect(calls).toBe(1);
    });

    // The other half of the restart trigger. A refused-token error on a count that started at the
    // beginning has no position to have been refused, so restarting would re-walk the same prefix
    // and report `restarted` for a failure the caller never caused.
    it('does not restart a refused-token failure on a count that supplied no position', async () => {
        let calls = 0;
        const client = fakeS3Client(async () => {
            calls++;
            throw Object.assign(new Error('bad token'), { name: 'InvalidArgument', $metadata: { httpStatusCode: 400 } });
        });
        clients.getS3Client.mockResolvedValue(client);

        await expect(firstValueFrom(service.measureBucketChunk(scope))).rejects.toThrow();

        expect(calls).toBe(1);
    });

    // isConnectivityError keys on this invented name; the grant-recovery pre-filter in
    // DynamicS3Service silently stops matching a count against a revoked host grant if the
    // remap is lost.
    it('maps a fetch TypeError to the connectivity-shaped HostNameError', async () => {
        clients.getS3Client.mockResolvedValue(fakeS3Client(async () => { throw new TypeError('Failed to fetch'); }));

        await expect(firstValueFrom(service.measureBucketChunk(scope))).rejects.toEqual(expect.objectContaining({ name: 'HostNameError' }));
    });
});

// The CloudWatch reading never dials AWS in these specs: `queryBucketMetrics` is the one method
// that does, isolated so it can be answered here without the real CloudWatch SDK client — the
// app-wide rule is that the SDK package is reached only through the dynamic import inside that
// method, so a spec importing it as a value would be a second reference.
describe('S3LocalService.readBucketMetrics', () => {
    let service: S3LocalService;
    let clients: MockedObject<S3ClientService>;
    let creds: MockedObject<CredentialsStorageService>;
    let cache: MockedObject<BucketRegionCacheService>;
    let hostPermissions: MockedObject<HostPermissions>;
    let zone: NgZone;
    const wasTarget = environment.target;

    const scope = { connectionId: 'c1', rootId: 'b1' } as any;
    const awsConnection = { connectionId: 'c1', serviceEndpoint: '', accessKey: 'AK', secretKey: 'SK' } as any;
    const at = new Date('2026-09-26T00:00:00.000Z');
    const goodResults = [
        { Id: 'bytesStandardStorage', Timestamps: [at], Values: [1000] },
        { Id: 'objectsAllStorageTypes', Timestamps: [at], Values: [7] },
    ];

    afterEach(() => {
        environment.target = wasTarget;
    });

    beforeEach(() => {
        clients = spyObj<S3ClientService>('S3ClientService', ['getS3Client', 'createS3Client', 'resolveCredentials', 'correctingClient', 'signingClient']);
        withRealRegionClients(clients);
        clients.resolveCredentials.mockResolvedValue({ accessKey: 'AK', secretKey: 'SK' } as any);
        creds = spyObj<CredentialsStorageService>('CredentialsStorageService', ['getS3', 'put', 'remove', 'getAll']);
        creds.getS3.mockResolvedValue(awsConnection);
        cache = regionCacheStub();
        hostPermissions = spyObj<HostPermissions>('HostPermissions', ['contains', 'request']);

        TestBed.configureTestingModule({
            providers: [
                S3LocalService,
                ...exposureDeps(probeStub(), cache),
                { provide: S3ClientService, useValue: clients },
                { provide: CredentialsStorageService, useValue: creds },
                { provide: HostPermissions, useValue: hostPermissions },
            ],
        });
        service = TestBed.inject(S3LocalService);
        zone = TestBed.inject(NgZone);
    });

    /** Stands in for the one method that ever dials CloudWatch. */
    function stubQuery(outcome: any[] | Error): MockInstance {
        const spy = vi.spyOn(service as any, 'queryBucketMetrics').mockImplementation(() => undefined);
        return outcome instanceof Error ? spy.mockRejectedValue(outcome) : spy.mockResolvedValue(outcome);
    }

    const readError = (): Promise<any> => firstValueFrom(service.readBucketMetrics(scope)).catch(e => e);

    it('rejects a non-AWS endpoint with UnsupportedOnTarget and sends nothing', async () => {
        creds.getS3.mockResolvedValue({ ...awsConnection, serviceEndpoint: 'https://minio.example.com' });
        cache.get.mockResolvedValue('eu-west-1');
        const spy = stubQuery(goodResults);

        const error = await readError();

        expect(error.name).toBe('UnsupportedOnTarget');
        expect(spy).not.toHaveBeenCalled();
    });

    // desktopApp() reads environment.target at call time, so this branch is testable the same
    // way bucket-size.component.spec.ts already exercises it: mutate, assert, restore.
    it('refuses on desktop with UnsupportedOnTarget and builds no client', async () => {
        environment.target = 'desktop';
        cache.get.mockResolvedValue('eu-west-1');
        const spy = stubQuery(goodResults);

        const error = await readError();

        expect(error.name).toBe('UnsupportedOnTarget');
        expect(spy).not.toHaveBeenCalled();
        expect(creds.getS3).not.toHaveBeenCalled();
        expect(clients.resolveCredentials).not.toHaveBeenCalled();
    });

    it('treats a blank endpoint as AWS, as everywhere else in this tree', async () => {
        creds.getS3.mockResolvedValue({ ...awsConnection, serviceEndpoint: '' });
        cache.get.mockResolvedValue('eu-west-1');
        stubQuery(goodResults);

        const metrics = await firstValueFrom(service.readBucketMetrics(scope));

        expect(metrics.bytes).toBe(1000);
    });

    it('rejects when neither the cache nor the connection names a region, and sends nothing', async () => {
        cache.get.mockResolvedValue(undefined);
        creds.getS3.mockResolvedValue({ ...awsConnection, region: undefined });
        const spy = stubQuery(goodResults);

        const error = await readError();

        expect(error.name).toBe('UnsupportedOnTarget');
        expect(spy).not.toHaveBeenCalled();
    });

    it('prefers the cached region over the connection region', async () => {
        cache.get.mockResolvedValue('eu-west-1');
        creds.getS3.mockResolvedValue({ ...awsConnection, region: 'us-east-1' });
        const spy = stubQuery(goodResults);

        await firstValueFrom(service.readBucketMetrics(scope));

        expect(vi.mocked(spy).mock.lastCall[0]).toBe('eu-west-1');
    });

    it('falls back to the connection region when the cache is empty', async () => {
        cache.get.mockResolvedValue(undefined);
        creds.getS3.mockResolvedValue({ ...awsConnection, region: 'us-east-1' });
        const spy = stubQuery(goodResults);

        await firstValueFrom(service.readBucketMetrics(scope));

        expect(vi.mocked(spy).mock.lastCall[0]).toBe('us-east-1');
    });

    it('propagates AccessDenied from the send as an error carrying that name', async () => {
        cache.get.mockResolvedValue('eu-west-1');
        stubQuery(Object.assign(new Error('denied'), { name: 'AccessDenied' }));

        const error = await readError();

        expect(error.name).toBe('AccessDenied');
    });

    it('never touches the host-permission seam: an AWS connection already grants amazonaws.com', async () => {
        cache.get.mockResolvedValue('eu-west-1');
        stubQuery(goodResults);

        await firstValueFrom(service.readBucketMetrics(scope));

        expect(hostPermissions.contains).not.toHaveBeenCalled();
        expect(hostPermissions.request).not.toHaveBeenCalled();
    });

    it('rejects with a message naming the region when nothing has a datapoint', async () => {
        cache.get.mockResolvedValue('eu-west-1');
        stubQuery([]);

        const error = await readError();

        expect(error.message).toContain('eu-west-1');
    });

    it('resolves to the summed reading on a good response', async () => {
        cache.get.mockResolvedValue('eu-west-1');
        stubQuery([
            { Id: 'bytesStandardStorage', Timestamps: [at], Values: [1000] },
            { Id: 'bytesGlacierStorage', Timestamps: [at], Values: [24] },
            { Id: 'objectsAllStorageTypes', Timestamps: [at], Values: [7] },
        ]);

        const metrics = await firstValueFrom(service.readBucketMetrics(scope));

        expect(metrics).toEqual({ bucket: 'b1', bytes: 1024, objects: 7, reportedAt: at.toISOString() });
    });

    // The pass must not depend on how many turns the CloudWatch call's wire takes — the same
    // assertion shape the zone-discipline describe below uses for every other SDK operation.
    it('runs the CloudWatch call outside the Angular zone', async () => {
        cache.get.mockResolvedValue('eu-west-1');
        // Answered by answerOverTurns before each call.
        const spy = vi.spyOn(service as any, 'queryBucketMetrics') as MockInstance<() => Promise<unknown>>;
        const resultsAfter = async (turns: number) => {
            for (let i = 0; i < turns; i++) {
                await new Promise(resolve => setTimeout(resolve));
            }
            return goodResults;
        };
        const answerOverTurns = (turns: number) => spy.mockImplementation(() => resultsAfter(turns));

        answerOverTurns(1);
        const few = await ticksDuring(zone, () => firstValueFrom(service.readBucketMetrics(scope)));
        answerOverTurns(8);
        const many = await ticksDuring(zone, () => firstValueFrom(service.readBucketMetrics(scope)));

        expect(many).toBe(few);
    });
});

// A ranged read collects its body chunk by chunk, in the pieces the network hands over. Zone.js
// sees each one land, and NgZone answers each with a whole-application change detection pass:
// with the explorer open that is a walk of every pane and every row, thousands of times per
// object, and the tab stops answering.
describe('S3LocalService moves objects outside the Angular zone', () => {
    let service: S3LocalService;
    let clients: MockedObject<S3ClientService>;
    let probe: ProbeStub;
    let zone: NgZone;

    const source = { connectionId: 'c1', rootId: 'src' } as any;
    const destination = { connectionId: 'c2', rootId: 'dst' } as any;
    const object = { bucket: 'src', key: 'k', size: 16 } as any;

    beforeEach(() => {
        clients = spyObj<S3ClientService>('S3ClientService', ['getS3Client', 'createS3Client', 'resolveCredentials', 'correctingClient', 'signingClient']);
        withRealRegionClients(clients);
        clients.resolveCredentials.mockResolvedValue({ accessKey: 'AK', secretKey: 'SK' } as any);
        probe = probeStub();
        const creds = spyObj<CredentialsStorageService>('CredentialsStorageService', ['getS3', 'put', 'remove', 'getAll']);
        creds.getS3.mockImplementation(async (id: string) => ({ connectionId: id, serviceEndpoint: `https://${id}.example.com` } as any));

        TestBed.configureTestingModule({
            providers: [
                S3LocalService,
                ...exposureDeps(probe, regionCacheStub('eu-west-1')),
                { provide: S3ClientService, useValue: clients },
                { provide: CredentialsStorageService, useValue: creds },
            ]
        });
        service = TestBed.inject(S3LocalService);
        zone = TestBed.inject(NgZone);
    });

    /** A client whose every command crosses `turns` turns of the event loop before it answers,
     *  as a real one does: the fetch resolves, the headers arrive, the body is read. */
    function answeringOver(turns: number): void {
        clients.getS3Client.mockResolvedValue(fakeS3Client(async (command: any) => {
            for (let i = 0; i < turns; i++) {
                await new Promise(resolve => setTimeout(resolve));
            }
            if (command instanceof HeadObjectCommand) {
                return { ContentLength: 16, ETag: '"e"', ContentType: 'application/octet-stream' };
            }
            if (command instanceof GetObjectCommand) {
                return { Body: streamedBody(new Uint8Array(16), turns) };
            }
            if (command instanceof ListObjectVersionsCommand) {
                return { Versions: [{ Key: 'k', VersionId: 'v2', IsLatest: true, Size: 16 }, { Key: 'k', VersionId: 'v1', Size: 8 }] };
            }
            if (command instanceof GetBucketVersioningCommand) {
                return { Status: 'Enabled' };
            }
            if (command instanceof ListMultipartUploadsCommand) {
                return command.input.KeyMarker
                    ? { Uploads: [{ Key: 'b', UploadId: 'u2', Initiated: new Date() }] }
                    : { Uploads: [{ Key: 'a', UploadId: 'u1', Initiated: new Date() }],
                        IsTruncated: true, NextKeyMarker: 'a', NextUploadIdMarker: 'u1' };
            }
            return { ETag: '"p"' };
        }));
    }

    /** A folder copy is hundreds of these in a row, and a pass per turn of each one's wire
     *  is what freezes the tab: the passes must not depend on how many turns a command takes. */
    async function expectPassesIndependentOfTheWire(work: () => Promise<unknown>): Promise<void> {
        answeringOver(1);
        const few = await ticksDuring(zone, work);
        answeringOver(8);
        const many = await ticksDuring(zone, work);

        expect(many).toBe(few);
    }

    it('looks an item up without a pass per turn of its commands', () => expectPassesIndependentOfTheWire(() => firstValueFrom(service.describeObject(source, 'k'))));

    it('delivers a looked-up item inside the zone', async () => {
        answeringOver(1);
        let delivered = false;
        await firstValueFrom(service.describeObject(source, 'k').pipe(tap(() => delivered = NgZone.isInAngularZone())));
        expect(delivered).toBe(true);
    });

    it('reads a part without a change detection pass per chunk', async () => {
        const read = (chunks: number) => {
            clients.getS3Client.mockResolvedValue(
            // A body arrives over several turns of the event loop, not several microtasks.
            fakeS3Client(async () => ({ Body: streamedBody(new Uint8Array(64), chunks) })));
            return ticksDuring(zone, () => firstValueFrom(service.readRange(source, 'k', { partNumber: 1, start: 0, end: 64 }, '"e"')));
        };

        const few = await read(8);
        const many = await read(64);

        expect(many).toBe(few);
    });

    it('copies an object across connections without a pass per command', () => expectPassesIndependentOfTheWire(() => firstValueFrom(service.copyObject(source, object, 'dst', 'k2', false, destination))));

    it('copies an object within one connection without a pass per command', () => expectPassesIndependentOfTheWire(() => firstValueFrom(service.copyObject(source, object, 'src', 'k2', false, source))));

    it('writes an object without a pass per command', () => expectPassesIndependentOfTheWire(() => firstValueFrom(service.uploadParts({
        scope: destination, key: 'k', size: 16, partSize: 16, concurrency: 1,
        body: () => of(new Blob([new Uint8Array(16)])),
    }))));

    it('reads metadata without a pass per command', () => expectPassesIndependentOfTheWire(() => firstValueFrom(service.getMetadata(source, 'k'))));

    it('lists unfinished uploads without a pass per page', () => expectPassesIndependentOfTheWire(() => firstValueFrom(service.listUnfinishedUploads(source))));

    // The Version history dialog lists a page, reads the bucket's state and HEADs each version it
    // selects: each is SDK commands crossing several turns, and none may cost a pass per turn.
    it('lists a file\'s versions without a pass per command', () => expectPassesIndependentOfTheWire(() => firstValueFrom(service.listObjectVersions(source, 'k'))));

    it('reads a bucket\'s versioning without a pass per command', () => expectPassesIndependentOfTheWire(() => firstValueFrom(service.getBucketVersioning(source))));

    it('reads a version\'s metadata without a pass per command', () => expectPassesIndependentOfTheWire(() => firstValueFrom(service.getVersionMetadata(source, { key: 'k', versionId: 'v1' }))));

    it('restores a version without a pass per command', () => expectPassesIndependentOfTheWire(() => firstValueFrom(service.restoreVersion(source, { key: 'k', versionId: 'v1' }))));

    // A chunk is up to fifty ListObjectsV2 calls in a row: a pass per turn of any one of them
    // is the same freeze, reached over a count instead of a copy. The assertion must not depend
    // on how many turns a page's wire takes, so it compares few turns against many rather than
    // asserting a fixed tick count.
    it('counts two pages without a pass per turn of the wire', async () => {
        const count = (turns: number) => {
            const overTurns = async <T>(answer: T): Promise<T> => {
                for (let i = 0; i < turns; i++) {
                    await new Promise(resolve => setTimeout(resolve));
                }
                return answer;
            };
            let call = 0;
            clients.getS3Client.mockResolvedValue(fakeS3Client(() => overTurns(++call === 1
                ? { Contents: [{ Key: 'a', Size: 10 }], IsTruncated: true, NextContinuationToken: 't1' }
                : { Contents: [{ Key: 'b', Size: 5 }], IsTruncated: false })));
            return ticksDuring(zone, () => firstValueFrom(service.measureBucketChunk(source)));
        };

        const few = await count(1);
        const many = await count(8);

        expect(many).toBe(few);
    });

    // Up to 25 buckets a run, each an SDK listing and two fetches: a pass per turn of any of
    // them is the same freeze, reached a different way.
    it('checks a bucket exposure without a pass per turn of the wire', async () => {
        const check = (turns: number) => {
            const overTurns = async <T>(answer: T): Promise<T> => {
                for (let i = 0; i < turns; i++) {
                    await new Promise(resolve => setTimeout(resolve));
                }
                return answer;
            };
            clients.createS3Client.mockReturnValue(fakeS3Client(() => overTurns({ Contents: [{ Key: 'k', Size: 16, ETag: '"e"' }] })));
            probe.get.mockImplementation(() => overTurns({ status: 403 }));
            return ticksDuring(zone, () => firstValueFrom(service.checkExposure(source)));
        };

        const few = await check(1);
        const many = await check(8);

        expect(many).toBe(few);
    });

    it('still delivers a reading inside the zone', async () => {
        clients.createS3Client.mockReturnValue(fakeS3Client(async () => ({ Contents: [] })));
        let delivered: boolean | null = null;

        await zone.run(() => firstValueFrom(service.checkExposure(source).pipe(tap(() => delivered = NgZone.isInAngularZone()))));

        expect(delivered).toBe(true);
    });

    // The copy queue asks from outside the zone: an outcome brought in for it is a pass per object.
    for (const [what, to, bucket] of [['within one connection', 'source', 'src'], ['across connections', 'destination', 'dst']] as const) {
        it(`hands a copy ${what} to a caller outside the zone without entering it`, async () => {
            answeringOver(1);
            const into = to === 'source' ? source : destination;
            let delivered: boolean | null = null;

            const passes = await ticksFromOutside(zone, () => firstValueFrom(service.copyObject(source, object, bucket, 'k2', false, into)
                .pipe(tap(() => delivered = NgZone.isInAngularZone()))));

            expect(delivered).toBe(false);
            expect(passes).toBe(0);
        });
    }

    it('still delivers a copy inside the zone', async () => {
        answeringOver(1);
        let delivered: boolean | null = null;

        await zone.run(() => firstValueFrom(service.copyObject(source, object, 'dst', 'k2', false, destination)
            .pipe(tap(() => delivered = NgZone.isInAngularZone()))));

        expect(delivered).toBe(true);
    });
});

describe('S3LocalService.measureHistoryChunk', () => {
    let service: S3LocalService;
    let clients: MockedObject<S3ClientService>;

    const scope = { connectionId: 'c1', rootId: 'b1' } as any;

    function pagingClient(pages: any[]): { client: any; inputs: any[] } {
        const inputs: any[] = [];
        let n = 0;
        return { inputs, client: fakeS3Client(async (cmd: any) => { inputs.push(cmd.input); return pages[n++]; }) };
    }

    beforeEach(() => {
        clients = spyObj<S3ClientService>('S3ClientService', ['getS3Client', 'createS3Client']);
        const creds = spyObj<CredentialsStorageService>('CredentialsStorageService', ['getS3', 'put', 'remove', 'getAll']);
        creds.getS3.mockResolvedValue({ connectionId: 'c1', serviceEndpoint: 'https://s3.amazonaws.com' } as any);
        TestBed.configureTestingModule({
            providers: [
                S3LocalService,
                ...exposureDeps(),
                { provide: S3ClientService, useValue: clients },
                { provide: CredentialsStorageService, useValue: creds },
            ],
        });
        service = TestBed.inject(S3LocalService);
    });

    it('counts old versions and delete markers across pages, and not the current versions\' bytes', async () => {
        const { client, inputs } = pagingClient([
            {
                Versions: [{ Key: 'a', Size: 10, IsLatest: true }, { Key: 'a', Size: 7, IsLatest: false }],
                DeleteMarkers: [{ Key: 'b', IsLatest: true }],
                IsTruncated: true, NextKeyMarker: 'a', NextVersionIdMarker: 'v1',
            },
            { Versions: [{ Key: 'b', Size: 3, IsLatest: false }], IsTruncated: false },
        ]);
        clients.getS3Client.mockResolvedValue(client);

        const chunk = await firstValueFrom(service.measureHistoryChunk(scope));

        expect(chunk).toEqual({ noncurrentBytes: 10, noncurrentVersions: 2, deleteMarkers: 1, entries: 4 });
        expect(inputs[1]).toEqual(expect.objectContaining({ KeyMarker: 'a', VersionIdMarker: 'v1' }));
    });

    it('stops at the page budget and hands back where to continue', async () => {
        const pages = Array.from({ length: CHUNK_PAGES + 2 }, (_, i) => ({
            Versions: [], IsTruncated: true, NextKeyMarker: `k${i}`, NextVersionIdMarker: `v${i}`,
        }));
        const { client, inputs } = pagingClient(pages);
        clients.getS3Client.mockResolvedValue(client);

        const chunk = await firstValueFrom(service.measureHistoryChunk(scope, { keyMarker: 'start' }));

        expect(inputs.length).toBe(CHUNK_PAGES);
        expect(inputs[0].KeyMarker).toBe('start');
        expect(chunk.next).toEqual({ keyMarker: `k${CHUNK_PAGES - 1}`, versionIdMarker: `v${CHUNK_PAGES - 1}` });
    });

    it('ends the walk when the provider hands back the same position', async () => {
        const stuck = { Versions: [], IsTruncated: true, NextKeyMarker: 'same', NextVersionIdMarker: 'same' };
        const { client, inputs } = pagingClient([stuck, stuck, stuck]);
        clients.getS3Client.mockResolvedValue(client);

        const chunk = await firstValueFrom(service.measureHistoryChunk(scope));

        expect(inputs.length).toBe(2);
        expect(chunk.next).toBeUndefined();
    });
});
