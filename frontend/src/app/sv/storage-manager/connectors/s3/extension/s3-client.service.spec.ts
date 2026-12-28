import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { captureResponseHeaders, S3ClientService } from './s3-client.service';
import { StsService } from './sts.service';
import { BucketRegionCacheService } from './bucket-region-cache.service';
import { KeyValueStorage } from '../../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../../service/runtime/testing/fake-key-value-storage';
import { DeleteObjectsCommand, GetBucketLocationCommand, GetObjectCommand, ListBucketsCommand, ListObjectsV2Command, UploadPartCommand } from '@aws-sdk/client-s3';
import { HttpResponse } from '@smithy/protocol-http';
import { spyObj } from '../../../../../../testing/spy-obj';

describe('S3ClientService', () => {
    let service: S3ClientService;
    let stsServiceMock: MockedObject<StsService>;
    let bucketRegionCache: BucketRegionCacheService;

    beforeEach(() => {
        stsServiceMock = spyObj<StsService>('StsService', ['getCredentials']);
        TestBed.configureTestingModule({
            providers: [
                S3ClientService,
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: StsService, useValue: stsServiceMock },
            ],
        });
        service = TestBed.inject(S3ClientService);
        bucketRegionCache = TestBed.inject(BucketRegionCacheService);
    });

    describe('resolveCredentials', () => {
        it('returns static creds when assumeRole is off', async () => {
            const creds = await service.resolveCredentials({ accessKey: 'AK', secretKey: 'SK' } as any);
            expect(creds).toEqual({ accessKey: 'AK', secretKey: 'SK', sessionToken: undefined });
            expect(stsServiceMock.getCredentials).not.toHaveBeenCalled();
        });

        it('returns temp creds via STS when assumeRole + roleArn are set', async () => {
            stsServiceMock.getCredentials.mockResolvedValue({
                accessKeyId: 'TMP', secretAccessKey: 'TMPSEC', sessionToken: 'TOK',
            } as any);
            const creds = await service.resolveCredentials({
                accessKey: 'AK', secretKey: 'SK', assumeRole: true, roleArn: 'arn:aws:iam::1:role/x',
            } as any);
            expect(creds).toEqual({ accessKey: 'TMP', secretKey: 'TMPSEC', sessionToken: 'TOK' });
        });
    });

    describe('region resolution', () => {
        const awsConn = {
            connectionId: 'c1', accessKey: 'AK', secretKey: 'SK',
            serviceEndpoint: '', pathStyle: false,
        } as any;
        const regionOf = (client: any) => client.config.region();
        /** Real clients whose GetBucketLocation answers `answer`; returns the probes sent. */
        function probeAnswering(answer: () => Promise<any>): any[] {
            const probes: any[] = [];
            const real = service.createS3Client.bind(service);
            vi.spyOn(service, 'createS3Client').mockImplementation(((...args: any[]) => {
                const client: any = (real as any)(...args);
                client.send = async (command: any) => {
                    probes.push(command);
                    return answer();
                };
                return client;
            }) as any);
            return probes;
        }

        it('prefers a cached bucket region over the connection region', async () => {
            await bucketRegionCache.set('c1', 'eu-bucket', 'eu-central-1');
            const client = await service.getS3Client({ ...awsConn, region: 'us-east-1' }, 'eu-bucket');
            await expect(regionOf(client)).resolves.toEqual('eu-central-1');
        });

        it('falls back to the connection region, without probing GetBucketLocation', async () => {
            const probes = probeAnswering(async () => ({}));
            const client = await service.getS3Client({ ...awsConn, region: 'eu-west-1' }, 'b');
            await expect(regionOf(client)).resolves.toEqual('eu-west-1');
            expect(probes).toEqual([]);
        });

        it('probes GetBucketLocation when nothing else knows, and caches the answer', async () => {
            probeAnswering(async () => ({ LocationConstraint: 'ap-south-1' }));
            const client = await service.getS3Client({ ...awsConn, region: '' }, 'ap-bucket');
            await expect(regionOf(client)).resolves.toEqual('ap-south-1');
            await expect(bucketRegionCache.get('c1', 'ap-bucket')).resolves.toEqual('ap-south-1');
        });

        it('signs with the default region when the probe comes back empty', async () => {
            probeAnswering(async () => ({}));
            const client = await service.getS3Client({ ...awsConn, region: '' }, 'b');
            await expect(regionOf(client)).resolves.toEqual('us-east-1');
        });

        // AWS and MinIO send x-amz-bucket-region even on a refused GetBucketLocation.
        it('takes a refused probe\'s bucket-region header as the answer', async () => {
            probeAnswering(() => {
                const denied: any = Object.assign(new Error('Access Denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } });
                Object.defineProperty(denied, '$response', { value: { headers: { 'x-amz-bucket-region': 'eu-north-1' } } });
                return Promise.reject(denied);
            });
            const client = await service.getS3Client({ ...awsConn, region: '' }, 'nordic');
            await expect(regionOf(client)).resolves.toEqual('eu-north-1');
            await expect(bucketRegionCache.get('c1', 'nordic')).resolves.toEqual('eu-north-1');
        });
    });

    // A custom endpoint, as the server treats one: a region nobody typed is a guess the provider's own
    // refusal corrects. The fake clients answer like RunPod, which refuses any region but its own.
    describe('custom endpoint regions', () => {
        const runpod = {
            connectionId: 'rp', accessKey: 'AK', secretKey: 'SK',
            serviceEndpoint: 'https://s3api-eu-cz-1.runpod.io', pathStyle: true,
        } as any;
        const refusal = (signed: string, wanted: string) => ({
            name: 'AccessDenied', Code: 'AccessDenied', $metadata: { httpStatusCode: 401 },
            message: `the authorization header is malformed; the region '${signed}' is wrong; expecting '${wanted}'`,
        });
        let sent: {
            region: string;
            command: string;
        }[];

        /** Each built client signs for `region`; `answer` decides what the provider says to it. */
        function provider(answer: (region: string, command: any) => any) {
            sent = [];
            vi.spyOn(service, 'createS3Client').mockImplementation(((...args: any[]) => {
                const regionNow = async () => typeof args[3] === 'function' ? args[3]() : args[3];
                return {
                    middlewareStack: { add: () => undefined },
                    config: { region: regionNow },
                    send: async (command: any) => {
                        const region = await regionNow();
                        sent.push({ region, command: command.constructor.name });
                        const result = answer(region, command);
                        if (result instanceof Error || result?.$metadata)
                            throw result;
                        return result;
                    },
                };
            }) as any);
        }

        it('signs a region the user typed, never the cached one, and does not retry it', async () => {
            await bucketRegionCache.set('rp', 'vol', 'eu-cz-1');
            provider(region => refusal(region, 'eu-cz-1'));
            const client: any = await service.getS3Client({ ...runpod, region: 'us-east-1' }, 'vol');

            await expect(client.send(new ListObjectsV2Command({ Bucket: 'vol' }))).rejects.toEqual(expect.objectContaining({ name: 'AccessDenied' }));
            expect(sent.map(s => s.region)).toEqual(['us-east-1']);
        });

        it('starts from the region the endpoint names', async () => {
            provider(() => ({ LocationConstraint: 'eu-cz-1' }));
            const client: any = await service.getS3Client(runpod, 'vol');

            await expect(client.config.region()).resolves.toEqual('eu-cz-1');
            expect(sent).toEqual([{ region: 'eu-cz-1', command: 'GetBucketLocationCommand' }]);
            await expect(bucketRegionCache.get('rp', 'vol')).resolves.toEqual('eu-cz-1');
        });

        it('retries a refused call once in the region the refusal names', async () => {
            await bucketRegionCache.set('rp', 'vol', 'us-east-1');
            provider((region, command) => region === 'eu-cz-1' ? { Contents: [] } : refusal(region, 'eu-cz-1'));
            const client: any = await service.getS3Client(runpod, 'vol');

            await expect(client.send(new ListObjectsV2Command({ Bucket: 'vol' }))).resolves.not.toThrow();
            await expect(client.send(new ListObjectsV2Command({ Bucket: 'vol' }))).resolves.not.toThrow();
            expect(sent.map(s => s.region)).toEqual(['us-east-1', 'eu-cz-1', 'eu-cz-1']);
        });

        it('does not resend a streamed body: it is spent', async () => {
            await bucketRegionCache.set('rp', 'vol', 'us-east-1');
            provider(region => refusal(region, 'eu-cz-1'));
            const client: any = await service.getS3Client(runpod, 'vol');
            const Body = new ReadableStream();

            await expect(client.send(new UploadPartCommand({ Bucket: 'vol', Key: 'k', UploadId: 'u', PartNumber: 1, Body: Body as any }))).rejects.toThrow();
            await expect(client.send(new ListObjectsV2Command({ Bucket: 'vol' }))).rejects.toThrow();
            expect(sent.map(s => s.region)).toEqual(['us-east-1', 'eu-cz-1']);
        });

        it('learns an answer that differs from the guess only once a bucket call accepts it', async () => {
            provider((region, command) => command instanceof GetBucketLocationCommand
                ? { LocationConstraint: 'eu-cz-2' }
                : region === 'eu-cz-2' ? { Contents: [] } : refusal(region, 'eu-cz-2'));
            await service.getS3Client(runpod, 'vol');

            expect(sent).toEqual([
                { region: 'eu-cz-1', command: 'GetBucketLocationCommand' },
                { region: 'eu-cz-2', command: 'ListObjectsV2Command' },
            ]);
            await expect(bucketRegionCache.get('rp', 'vol')).resolves.toEqual('eu-cz-2');
        });

        it('keeps the guess for this session only when the answer is no signing region (Ceph\'s zonegroup, R2\'s hint)', async () => {
            const storage = TestBed.inject(KeyValueStorage);
            provider((region, command) => command instanceof GetBucketLocationCommand
                ? { LocationConstraint: 'default' }
                : region === 'eu-cz-1' ? { Contents: [] }
                    : Object.assign(new Error('Signature mismatch'), { name: 'SignatureDoesNotMatch', $metadata: { httpStatusCode: 403 } }));
            await service.getS3Client(runpod, 'vol');

            await expect(bucketRegionCache.get('rp', 'vol')).resolves.toEqual('eu-cz-1');
            await expect(storage.getAllWithPrefix('s3_region_')).resolves.toEqual({});
        });

        // A scoped key may not list the bucket's root: AccessDenied there still means the
        // request got past the signature check, so the answer is confirmed.
        it('learns the answer when the confirming call is denied by a scoped key', async () => {
            provider((region, command) => command instanceof GetBucketLocationCommand
                ? { LocationConstraint: 'eu-cz-2' }
                : Object.assign(new Error('Access Denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } }));
            await service.getS3Client(runpod, 'vol');

            await expect(bucketRegionCache.get('rp', 'vol')).resolves.toEqual('eu-cz-2');
        });

        it('does not take a SignatureDoesNotMatch as confirming the answer', async () => {
            const storage = TestBed.inject(KeyValueStorage);
            provider((region, command) => command instanceof GetBucketLocationCommand
                ? { LocationConstraint: 'eu-cz-2' }
                : Object.assign(new Error('Signature mismatch'), { name: 'SignatureDoesNotMatch', $metadata: { httpStatusCode: 403 } }));
            await service.getS3Client(runpod, 'vol');

            await expect(bucketRegionCache.get('rp', 'vol')).resolves.toEqual('eu-cz-1');
            await expect(storage.getAllWithPrefix('s3_region_')).resolves.toEqual({});
        });

        it('runs one probe for concurrent callers on a cold cache', async () => {
            provider(() => ({ LocationConstraint: 'eu-cz-1' }));
            await Promise.all([service.getS3Client(runpod, 'vol'), service.getS3Client(runpod, 'vol')]);

            expect(sent).toEqual([{ region: 'eu-cz-1', command: 'GetBucketLocationCommand' }]);
        });

        it('keeps a guess a probe could not confirm for this session only', async () => {
            const storage = TestBed.inject(KeyValueStorage);
            provider(() => Object.assign(new Error('Not implemented'), { name: 'NotImplemented', $metadata: { httpStatusCode: 501 } }));
            await service.getS3Client(runpod, 'vol');
            await service.getS3Client(runpod, 'vol');

            expect(sent.length).toBe(1);
            await expect(storage.getAllWithPrefix('s3_region_')).resolves.toEqual({});
        });
    });

    // A real client and middleware stack: the region is read per request, so the correction
    // switches this same client, and what a caller added to it stays.
    describe('correctingClient on a real S3Client', () => {
        it('signs the resend and every later command for the corrected region, keeping added middleware', async () => {
            const connection = { connectionId: 'rp', serviceEndpoint: 'https://s3api-eu-cz-1.runpod.io', pathStyle: true } as any;
            const s3: any = service.correctingClient(connection, { accessKey: 'AK', secretKey: 'SK' }, 'us-east-1', 'vol');
            const scopes: string[] = [];
            s3.config.requestHandler = {
                handle: async (request: any) => {
                    const scope = /Credential=[^/]+\/\d+\/([^/]+)\//.exec(request.headers.authorization)?.[1];
                    scopes.push(scope);
                    return scope === 'eu-cz-1'
                        ? { response: new HttpResponse({ statusCode: 200, headers: { 'x-test': 'kept' },
                                body: new TextEncoder().encode('<ListBucketResult></ListBucketResult>') }) }
                        : { response: new HttpResponse({ statusCode: 401, headers: {},
                                body: new TextEncoder().encode('<Error><Code>AccessDenied</Code><Message>the authorization header is '
                                    + `malformed; the region '${scope}' is wrong; expecting 'eu-cz-1'</Message></Error>`) }) };
                },
            };
            const sink = captureResponseHeaders(s3);

            await s3.send(new ListObjectsV2Command({ Bucket: 'vol' }));
            await s3.send(new ListObjectsV2Command({ Bucket: 'vol' }));

            expect(scopes).toEqual(['us-east-1', 'eu-cz-1', 'eu-cz-1']);
            expect(sink.headers['x-test']).toBe('kept');
            await expect(bucketRegionCache.get('rp', 'vol')).resolves.toEqual('eu-cz-1');
        });
    });

    // Real middleware stack, stubbed transport: the learner must see the SDK's own error, whose
    // x-amz-bucket-region sits on the non-enumerable $response. A mock error would not prove that.
    describe('learnBucketRegion middleware', () => {
        const conn = {
            connectionId: 'c1', accessKey: 'AK', secretKey: 'SK',
            serviceEndpoint: '', region: 'us-east-1', pathStyle: false,
        } as any;

        function respondWith(statusCode: number, headers: Record<string, string>, body: string) {
            return {
                handle: async () => ({
                    response: new HttpResponse({ statusCode, headers, body: new TextEncoder().encode(body) }),
                }),
            };
        }

        const redirectBody = '<?xml version="1.0" encoding="UTF-8"?><Error><Code>PermanentRedirect</Code>'
            + '<Message>must be addressed using the specified endpoint</Message></Error>';

        it('caches the region a 301 names', async () => {
            const s3: any = await service.getS3Client(conn, 'eu-bucket');
            s3.config.requestHandler = respondWith(301, { 'x-amz-bucket-region': 'eu-central-1' }, redirectBody);

            await expect(s3.send(new ListObjectsV2Command({ Bucket: 'eu-bucket' }))).rejects.toThrow();

            await expect(bucketRegionCache.get('c1', 'eu-bucket')).resolves.toEqual('eu-central-1');
        });

        it('records nothing when the failure names no region', async () => {
            const s3: any = await service.getS3Client(conn, 'b');
            s3.config.requestHandler = respondWith(403, {}, '<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code></Error>');

            await expect(s3.send(new ListObjectsV2Command({ Bucket: 'b' }))).rejects.toThrow();

            await expect(bucketRegionCache.get('c1', 'b')).resolves.toEqual(undefined);
        });
    });

    function clientAnswering(headers: Record<string, string>, body: any, statusCode = 200, endpoint = 'https://s3.us-east-1.amazonaws.com') {
        const s3: any = service.createS3Client('AK', 'SK', endpoint, 'us-east-1', false, 0);
        const sent: any[] = [];
        s3.config.requestHandler = {
            handle: async (request: any) => {
                sent.push(request);
                return { response: new HttpResponse({ statusCode, headers, body }) };
            },
        };
        return { s3, sent };
    }

    // The SDK's default computes a CRC32 in pure JavaScript over every part uploaded and every
    // byte downloaded, on the main thread: 66 ms per 5 MiB part, which at 40 MB/s is half of
    // every second, and the tab stops answering for the length of a copy.
    describe('checksums', () => {
        const headerNames = (request: any) => Object.keys(request.headers).map(name => name.toLowerCase());
        const checksumHeaders = (request: any) => headerNames(request)
            .filter(name => name.startsWith('x-amz-checksum-') || name === 'x-amz-sdk-checksum-algorithm');

        it('does not hash a part it uploads', async () => {
            const { s3, sent } = clientAnswering({ etag: '"p1"' }, new Uint8Array());

            await s3.send(new UploadPartCommand({
                Bucket: 'b', Key: 'k', UploadId: 'u', PartNumber: 1, Body: new Uint8Array(1024),
            }));

            expect(checksumHeaders(sent[0])).toEqual([]);
        });

        it('does not ask for a checksum to validate what it downloads', async () => {
            const { s3, sent } = clientAnswering({}, new Blob([]));

            await s3.send(new GetObjectCommand({ Bucket: 'b', Key: 'k' }));

            expect(headerNames(sent[0])).not.toContain('x-amz-checksum-mode');
        });

        // WHEN_REQUIRED is not "never": S3 refuses a DeleteObjects without one.
        it('still supplies the checksum a delete requires', async () => {
            const { s3, sent } = clientAnswering({}, new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8"?>'
                + '<DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"></DeleteResult>'));

            await s3.send(new DeleteObjectsCommand({ Bucket: 'b', Delete: { Objects: [{ Key: 'k' }] } }));

            expect(checksumHeaders(sent[0]).some(name => name.startsWith('x-amz-checksum-'))).toBe(true);
        });
    });

    describe('clock offset', () => {
        const HOUR = 3_600_000;
        const xml = (body: string) => new TextEncoder().encode(body);
        const LIST_BODY = xml('<ListAllMyBucketsResult><Buckets></Buckets></ListAllMyBucketsResult>');
        const skewedAnswer = () => clientAnswering({}, xml('<?xml version="1.0" encoding="UTF-8"?>'
            + '<Error><Code>RequestTimeTooSkewed</Code>'
            + `<ServerTime>${new Date(Date.now() + HOUR).toISOString()}</ServerTime></Error>`), 403);

        async function nextClientSkewMs(endpoint?: string) {
            const next = clientAnswering({}, LIST_BODY, 200, endpoint);
            await next.s3.send(new ListBucketsCommand({}));
            return skewOf(next.sent[0]);
        }

        function skewOf(request: any) {
            const stamp = request.headers['x-amz-date'];
            return Date.parse(stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z')) - Date.now();
        }

        async function expectNextClientSignsAnHourAhead() {
            expect(await nextClientSkewMs()).toBeGreaterThan(HOUR - 60_000);
        }

        it('signs a new client with the offset a refused request taught an earlier one', async () => {
            await expect(skewedAnswer().s3.send(new ListBucketsCommand({}))).rejects.toThrow();

            await expectNextClientSignsAnHourAhead();
        });

        it('signs a new client with the offset a successful response taught an earlier one', async () => {
            await clientAnswering({ date: new Date(Date.now() + HOUR).toUTCString() }, LIST_BODY)
                .s3.send(new ListBucketsCommand({}));

            await expectNextClientSignsAnHourAhead();
        });

        it('keeps the learned offset when a client built before it fails without an answer', async () => {
            const stale: any = service.createS3Client('AK', 'SK', 'https://s3.us-east-1.amazonaws.com', 'us-east-1', false, 0);
            stale.config.requestHandler = { handle: () => Promise.reject(new TypeError('Failed to fetch')) };
            await expect(skewedAnswer().s3.send(new ListBucketsCommand({}))).rejects.toThrow();

            await expect(stale.send(new ListBucketsCommand({}))).rejects.toThrow();

            await expectNextClientSignsAnHourAhead();
        });

        it('keeps a later correction when a client that learned earlier fails without an answer', async () => {
            const early = skewedAnswer();
            await expect(early.s3.send(new ListBucketsCommand({}))).rejects.toThrow();
            await clientAnswering({ date: new Date().toUTCString() }, LIST_BODY).s3.send(new ListBucketsCommand({}));
            early.s3.config.requestHandler = { handle: () => Promise.reject(new TypeError('Failed to fetch')) };

            await expect(early.s3.send(new ListBucketsCommand({}))).rejects.toThrow();

            expect(Math.abs(await nextClientSkewMs())).toBeLessThan(60_000);
        });

        // A connection test runs with no retries, so without this its first attempt is the answer.
        it('resends once with the corrected clock even on a client with no retries', async () => {
            const { s3, sent } = clientAnswering({}, LIST_BODY);
            const skewed = skewedAnswer().s3.config.requestHandler;
            let calls = 0;
            const answer = s3.config.requestHandler;
            s3.config.requestHandler = { handle: (request: any) => (calls++ === 0 ? skewed : answer).handle(request) };

            await s3.send(new ListBucketsCommand({}));

            expect(calls).toBe(2);
            expect(skewOf(sent[0])).toBeGreaterThan(HOUR - 60_000);
        });

        // The message tells the user to fix the clock; a share link signs without a request to relearn from.
        it('forgets the offset once the device clock jumps', async () => {
            await expect(skewedAnswer().s3.send(new ListBucketsCommand({}))).rejects.toThrow();
            const corrected = Date.now() + HOUR;
            vi.spyOn(Date, 'now').mockImplementation(() => corrected);

            const next: any = service.createS3Client('AK', 'SK', 'https://s3.us-east-1.amazonaws.com', 'us-east-1', false, 0);

            expect(next.config.systemClockOffset).toBe(0);
        });

        // SDK 3.97x+ samples the server clock on every success against the request's midpoint: a
        // part that took six minutes reads as a clock three minutes behind.
        it('does not share an offset sampled across a slow command', async () => {
            const wallStart = Date.now();
            const monotonicStart = performance.now();
            let now = wallStart;
            vi.spyOn(Date, 'now').mockImplementation(() => now);
            vi.spyOn(performance, 'now').mockImplementation(() => monotonicStart + (now - wallStart));
            const { s3 } = clientAnswering({}, LIST_BODY);
            const answer = s3.config.requestHandler;
            s3.config.requestHandler = { handle: async (request: any) => {
                    now += 6 * 60_000;
                    const response = await answer.handle(request);
                    response.response.headers = { date: new Date(now).toUTCString() };
                    return response;
                } };

            await s3.send(new ListBucketsCommand({}));

            expect(s3.config.systemClockOffset).toBeGreaterThan(60_000);
            expect(Math.abs(await nextClientSkewMs())).toBeLessThan(60_000);
        });

        it('does not lend one server clock offset to another server', async () => {
            await expect(skewedAnswer().s3.send(new ListBucketsCommand({}))).rejects.toThrow();

            expect(Math.abs(await nextClientSkewMs('https://minio.example.com'))).toBeLessThan(60_000);
        });
    });

    describe('captureResponseHeaders', () => {
        function clientRespondingWith(headers: Record<string, string>) {
            const s3: any = service.createS3Client('AK', 'SK', 'https://s3.us-east-1.amazonaws.com', 'us-east-1', false);
            s3.config.requestHandler = {
                handle: async () => ({
                    response: new HttpResponse({
                        statusCode: 200,
                        headers,
                        body: new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8"?>' +
                            '<ListAllMyBucketsResult><Buckets></Buckets></ListAllMyBucketsResult>'),
                    }),
                }),
            };
            return s3;
        }

        it('is not installed unless a caller opts in', () => {
            const s3 = service.createS3Client('AK', 'SK', 'https://s3.us-east-1.amazonaws.com', 'us-east-1', false);
            expect(s3.middlewareStack.identify().join('\n')).not.toContain('captureResponseHeaders');
        });

        it('starts empty before any command is sent', () => {
            const sink = captureResponseHeaders(clientRespondingWith({}));
            expect(sink.headers).toEqual({});
        });

        // Drives a real command through the real (client + command) middleware stack with only the
        // transport stubbed, so it fails if the capture stops observing actual responses — the
        // original bug read `$metadata.httpHeaders`, which the SDK never populates, and every
        // mock-based test still passed.
        //
        // It does NOT pin the registration priority: the capture reads `result.response`, which is
        // available at every position in the deserialize step, so flipping to `low` keeps this
        // green (verified). The end-to-end guard lives in
        // e2e/specs/endpoint-bucket-detection.spec.ts.
        it('records x-amz-bucket-region on a real ListBuckets round trip', async () => {
            const s3 = clientRespondingWith({ 'x-amz-bucket-region': 'eu-west-1' });
            const sink = captureResponseHeaders(s3);

            await s3.send(new ListBucketsCommand({}));

            expect(sink.headers['x-amz-bucket-region']).toBe('eu-west-1');
        });

        it('leaves the sink empty when the response carries no headers', async () => {
            const s3 = clientRespondingWith({});
            const sink = captureResponseHeaders(s3);

            await s3.send(new ListBucketsCommand({}));

            expect(sink.headers['x-amz-bucket-region']).toBeUndefined();
        });
    });
});
