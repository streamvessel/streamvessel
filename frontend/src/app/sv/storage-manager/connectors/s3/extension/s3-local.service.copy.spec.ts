import type { Mock, MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { S3LocalService, sameEndpoint } from './s3-local.service';
import { firstValueFrom } from 'rxjs';
import { MAX_SINGLE_COPY_BYTES, MULTIPART_THRESHOLD_BYTES, RELAY_PART_BYTES } from '../../../service/multipart-plan';
import { SourceChangedError } from '../../../service/multipart-errors';
import { S3ClientService } from './s3-client.service';
import { CredentialsStorageService } from '../../../service/credentials-storage.service';
import { S3Object } from '../../../service/dto/s3-object';
import { ConnectionScope } from '../../../common/connection-scope';
import { AnonymousProbe } from '../../../../../service/runtime/anonymous-probe';
import { BucketRegionCacheService } from './bucket-region-cache.service';
import { spyObj } from '../../../../../../testing/spy-obj';

describe('S3LocalService.copyObjectAsync', () => {
    let service: S3LocalService;
    let s3ClientService: MockedObject<S3ClientService>;
    let credentials: MockedObject<CredentialsStorageService>;
    let sendSpy: Mock;

    const sd: ConnectionScope = { connectionId: 'c1', rootId: 'bucket' };
    const conn = {
        connectionId: 'c1', accessKey: 'AK', secretKey: 'SK',
        serviceEndpoint: 's3.example.com', region: 'us-east-1', pathStyle: false,
    } as any;

    function object(key: string): S3Object {
        return { bucket: 'bucket', key, size: 1, lastModified: '' };
    }

    function commandOf(spy: Mock): string {
        return vi.mocked(spy).mock.lastCall[0].constructor.name;
    }

    beforeEach(() => {
        sendSpy = vi.fn().mockResolvedValue({});
        s3ClientService = spyObj<S3ClientService>('S3ClientService', ['getS3Client']);
        s3ClientService.getS3Client.mockResolvedValue({ send: sendSpy } as any);
        credentials = spyObj<CredentialsStorageService>('CredentialsStorageService', ['getS3']);
        credentials.getS3.mockResolvedValue(conn);

        TestBed.configureTestingModule({
            providers: [
                S3LocalService,
                // checkExposure's two collaborators: neither resolves on its own in a test
                // injector, and nothing in this suite calls it.
                { provide: AnonymousProbe, useValue: { available: false, get: () => Promise.resolve({ status: 0 }) } },
                { provide: BucketRegionCacheService, useValue: spyObj<BucketRegionCacheService>('BucketRegionCacheService', ['get', 'set', 'clearConnection']) },
                { provide: S3ClientService, useValue: s3ClientService },
                { provide: CredentialsStorageService, useValue: credentials },
            ],
        });
        service = TestBed.inject(S3LocalService);
    });

    it('names the missing connection rather than blaming the host', async () => {
        credentials.getS3.mockResolvedValue(null);

        await expect(service.copyObjectAsync(sd, object('a/x.txt'), 'b', 'c/x.txt', false)).rejects.toThrowError(/connection/i);
    });

    it('writes nothing when both ends are the same object', async () => {
        const result = await service.copyObjectAsync(sd, object('a/x.txt'), 'bucket', 'a/x.txt', false);

        expect(result.skipped).toBe(true);
        expect(sendSpy).not.toHaveBeenCalled();
    });

    // A move onto itself would copy and then DELETE.
    it('does not delete the source when a move resolves to the same object', async () => {
        await service.copyObjectAsync(sd, object('a/x.txt'), 'bucket', 'a/x.txt', true);

        expect(sendSpy).not.toHaveBeenCalled();
    });

    it('still copies when only the key differs', async () => {
        await service.copyObjectAsync(sd, object('a/x.txt'), 'bucket', 'a/y.txt', false);

        expect(commandOf(sendSpy)).toBe('CopyObjectCommand');
    });

    describe('across two connections', () => {
        const otherSd: ConnectionScope = { connectionId: 'c2', rootId: 'other' };
        const conn2 = { ...conn, connectionId: 'c2' } as any;
        let destinationSent: any[];
        let head: any;
        /** What the source object holds, when a test reads it back; else zero bytes of the right length. */
        let sourceText: string | null;

        const rangeLength = (input: any) => {
            const [from, to] = String(input.Range).slice('bytes='.length).split('-').map(Number);
            return to - from + 1;
        };

        beforeEach(() => {
            destinationSent = [];
            sourceText = null;
            head = {
                ETag: '"e1"', ContentLength: 5, ContentType: 'text/plain', ContentLanguage: 'en',
                CacheControl: 'max-age=60', Metadata: { owner: 'ada' },
            };
            conn2.serviceEndpoint = conn.serviceEndpoint;
            credentials.getS3.mockImplementation((id: string) => Promise.resolve(id === 'c1' ? conn : conn2));
            sendSpy.mockImplementation((cmd: any) => {
                if (cmd.constructor.name === 'HeadObjectCommand') {
                    return Promise.resolve(head);
                }
                if (cmd.constructor.name === 'GetObjectCommand') {
                    const bytes = sourceText !== null
                        ? new TextEncoder().encode(sourceText)
                        : new Uint8Array(rangeLength(cmd.input));
                    return Promise.resolve({ Body: { transformToWebStream: () => new Blob([bytes]).stream() } });
                }
                return Promise.resolve({});
            });
            s3ClientService.getS3Client.mockImplementation((connection: any) => Promise.resolve(connection === conn2
                ? {
                    send: (cmd: any) => {
                        destinationSent.push(cmd);
                        if (cmd.constructor.name === 'CreateMultipartUploadCommand') {
                            return Promise.resolve({ UploadId: 'u-1' });
                        }
                        if (cmd.constructor.name === 'UploadPartCommand') {
                            return Promise.resolve({ ETag: `"p${cmd.input.PartNumber}"` });
                        }
                        return Promise.resolve({});
                    },
                } as any
                : { send: sendSpy } as any));
        });

        const copy = (deleteAfterCopy = false, key = 'a/x.txt', bucket = 'other') => firstValueFrom(service.copyObject(sd, object('a/x.txt'), bucket, key, deleteAfterCopy, otherSd));

        it('reads the source by range, pinned to its ETag, and writes it with its attributes', async () => {
            sourceText = 'hello';
            await copy();

            const get = vi.mocked(sendSpy).mock.calls.map(a => a[0]).find(c => c.constructor.name === 'GetObjectCommand');
            expect(get.input.Range).toBe('bytes=0-4');
            expect(get.input.IfMatch).toBe('"e1"');
            const put = destinationSent.find(c => c.constructor.name === 'PutObjectCommand');
            // A same-storage CopyObject preserves these for free; the relayed path has to
            // carry each one explicitly.
            expect(put.input).toEqual(expect.objectContaining({
                Bucket: 'other', Key: 'a/x.txt', ContentType: 'text/plain', ContentLanguage: 'en',
                CacheControl: 'max-age=60', Metadata: { owner: 'ada' },
            }));
            expect(put.input.Body instanceof Blob, 'a part is handed over as a Blob').toBe(true);
            expect(await (put.input.Body as Blob).text()).toBe('hello');
        });

        // Nothing here streams: a File-sized object arrives in parts the destination assembles,
        // each read as its own range and each sent as its own command.
        it('writes a large object part by part', async () => {
            head.ContentLength = MULTIPART_THRESHOLD_BYTES + 100;

            await copy();

            const parts = destinationSent.filter(c => c.constructor.name === 'UploadPartCommand').map(c => c.input);
            expect(parts.every(p => p.Body instanceof Blob), 'parts are handed over as Blobs').toBe(true);
            expect(parts.map(p => [p.PartNumber, p.Body.size]).sort((a, b) => a[0] - b[0]))
                .toEqual([[1, RELAY_PART_BYTES], [2, RELAY_PART_BYTES], [3, 100]]);
            const complete = destinationSent.find(c => c.constructor.name === 'CompleteMultipartUploadCommand');
            expect(complete.input.MultipartUpload.Parts).toEqual([
                { PartNumber: 1, ETag: '"p1"' }, { PartNumber: 2, ETag: '"p2"' }, { PartNumber: 3, ETag: '"p3"' },
            ]);
        });

        // The browser decodes on the way in, so a ranged read of a stored gzip never matches
        // the span it asked for; the old streamed copy re-labelled the decoded bytes as gzip.
        it('refuses a source stored with a content encoding', async () => {
            head.ContentEncoding = 'gzip';

            await expect(copy()).rejects.toThrowError(/compressed/);
            expect(destinationSent).toEqual([]);
        });

        it('refuses a source with no ETag to pin the parts to', async () => {
            delete head.ETag;

            await expect(copy()).rejects.toThrowError(/ETag/);
        });

        it('deletes the source only on a move', async () => {
            await copy(false);
            expect(vi.mocked(sendSpy).mock.calls.map(a => a[0].constructor.name)).not.toContain('DeleteObjectCommand');

            await copy(true);
            const commands = vi.mocked(sendSpy).mock.calls.map(a => a[0].constructor.name);
            expect(commands.indexOf('DeleteObjectCommand')).toBeGreaterThan(commands.indexOf('GetObjectCommand'));
        });

        it('writes nothing when two connections resolve to one object', async () => {
            const result = await copy(false, 'a/x.txt', 'bucket');

            expect(result.skipped).toBe(true);
            expect(destinationSent).toEqual([]);
        });

        it('copies when the two connections dial different servers', async () => {
            // Mutated in place, not cloned: the getS3Client fake matches conn2 by identity.
            conn2.serviceEndpoint = 'different.example.com';

            await copy(false, 'a/x.txt', 'bucket');

            expect(destinationSent.map(c => c.constructor.name)).toContain('PutObjectCommand');
        });
    });

    it('aborts the source read when the subscription is torn down', async () => {
        let captured: AbortSignal | undefined;
        let reached!: () => void;
        const sendReached = new Promise<void>(resolve => { reached = resolve; });
        sendSpy.mockImplementation((command: any, options: any) => {
            if (command.constructor.name === 'HeadObjectCommand') {
                return Promise.resolve({ ETag: '"e1"', ContentLength: 5 });
            }
            captured = options?.abortSignal;
            reached();
            return new Promise(() => { }); // never settles, so the copy stays in flight
        });

        const sub = service
            .copyObject(sd, object('a/x.txt'), 'bucket2', 'c/x.txt', false, { connectionId: 'c2', rootId: 'bucket2' })
            .subscribe({ error: () => { } });
        await sendReached;
        sub.unsubscribe();

        expect(captured).toBeDefined();
        expect(captured!.aborted).toBe(true);
    });

    it('aborts a same-storage copy when the subscription is torn down', async () => {
        let captured: AbortSignal | undefined;
        let reached!: () => void;
        const sendReached = new Promise<void>(resolve => { reached = resolve; });
        sendSpy.mockImplementation((_command: any, options: any) => {
            captured = options?.abortSignal;
            reached();
            return new Promise(() => { });
        });

        const sub = service
            .copyObject(sd, object('a/x.txt'), 'bucket', 'c/x.txt', false)
            .subscribe({ error: () => { } });
        await sendReached;
        sub.unsubscribe();

        expect(captured).toBeDefined();
        expect(captured!.aborted).toBe(true);
    });

    // The preflight guard only catches an abort that landed before the delete started.
    it('gives the source deletion the abort signal too', async () => {
        const controller = new AbortController();

        await service.copyObjectAsync(sd, object('a/x.txt'), 'bucket', 'c/x.txt', true, controller);

        const deleteCall = vi.mocked(sendSpy).mock.calls.find(call => call[0].constructor.name === 'DeleteObjectCommand');
        expect(deleteCall).toBeDefined();
        expect(deleteCall![1]?.abortSignal).toBe(controller.signal);
    });

    it('does not delete the source when the transfer was aborted', async () => {
        const controller = new AbortController();
        sendSpy.mockImplementation(() => {
            controller.abort();
            return Promise.resolve({});
        });

        await expect(service.copyObjectAsync(sd, object('a/x.txt'), 'bucket', 'c/x.txt', true, controller)).rejects.toThrow();

        const commands = vi.mocked(sendSpy).mock.calls.map(args => args[0].constructor.name);
        expect(commands).not.toContain('DeleteObjectCommand');
    });

    // S3 refuses one CopyObject above 5 GiB, so Cut and Paste and Rename failed outright.
    describe('within one connection past 5 GiB', () => {
        const SIZE = MAX_SINGLE_COPY_BYTES + 7;
        let sent: {
            name: string;
            input: any;
            signal?: AbortSignal;
        }[];
        let failPart: number | null;
        /** When set, every part copy is held in flight and this fires as the first one starts. */
        let holdParts: (() => void) | null;

        const big = (): S3Object => ({ bucket: 'bucket', key: 'a/big.bin', size: SIZE, lastModified: '' });
        const names = () => sent.map(s => s.name);

        beforeEach(() => {
            sent = [];
            failPart = null;
            holdParts = null;
            sendSpy.mockImplementation((cmd: any, options: any) => {
                const name = cmd.constructor.name;
                sent.push({ name, input: cmd.input, signal: options?.abortSignal });
                switch (name) {
                    case 'HeadObjectCommand':
                        return Promise.resolve({
                            ETag: '"src"', ContentLength: SIZE, ContentType: 'video/mp4', ContentEncoding: 'gzip',
                            Metadata: { owner: 'ada' },
                        });
                    case 'CreateMultipartUploadCommand':
                        return Promise.resolve({ UploadId: 'u-1' });
                    case 'UploadPartCopyCommand':
                        if (holdParts) {
                            holdParts();
                            return new Promise(() => { });
                        }
                        if (cmd.input.PartNumber === failPart) {
                            return Promise.reject(Object.assign(new Error('PreconditionFailed'), { $metadata: { httpStatusCode: 412 } }));
                        }
                        return Promise.resolve({ CopyPartResult: { ETag: `"p${cmd.input.PartNumber}"` } });
                    default:
                        return Promise.resolve({});
                }
            });
        });

        const copy = (deleteAfterCopy = false, onProgress?: (total: number) => void) => firstValueFrom(service.copyObject(sd, big(), 'bucket', 'a/renamed.bin', deleteAfterCopy, undefined, onProgress));

        it('copies part by part on the storage side, pinned to the source ETag, covering every byte', async () => {
            await copy();

            expect(names()).not.toContain('CopyObjectCommand');
            const parts = sent.filter(s => s.name === 'UploadPartCopyCommand').map(s => s.input)
                .sort((a, b) => a.PartNumber - b.PartNumber);
            let next = 0;
            for (const part of parts) {
                expect(part.CopySource).toBe('bucket/a/big.bin');
                expect(part.CopySourceIfMatch).toBe('"src"');
                const [from, to] = part.CopySourceRange.slice('bytes='.length).split('-').map(Number);
                expect(from).toBe(next);
                next = to + 1;
            }
            expect(next).toBe(SIZE);
            const complete = sent.find(s => s.name === 'CompleteMultipartUploadCommand')!.input;
            expect(complete.MultipartUpload.Parts.length).toBe(parts.length);
        });

        // A CopyObject keeps these by default; a multipart upload starts bare. The encoding too:
        // unlike a relay, nothing on this path decodes the bytes.
        it('carries the source attributes onto the new object', async () => {
            await copy();

            expect(sent.find(s => s.name === 'CreateMultipartUploadCommand')!.input).toEqual(expect.objectContaining({
                Bucket: 'bucket', Key: 'a/renamed.bin', ContentType: 'video/mp4', ContentEncoding: 'gzip',
                Metadata: { owner: 'ada' },
            }));
        });

        it('reports every byte as moved', async () => {
            let moved = 0;
            await copy(false, total => moved = total);

            expect(moved).toBe(SIZE);
        });

        it('deletes the source of a move only after the upload completes', async () => {
            const result = await copy(true);

            expect(result.moved).toBe(true);
            const order = names();
            expect(order.indexOf('DeleteObjectCommand')).toBeGreaterThan(order.indexOf('CompleteMultipartUploadCommand'));
            expect(sent.find(s => s.name === 'DeleteObjectCommand')!.input.Key).toBe('a/big.bin');
        });

        it('aborts the upload and keeps the source when the source changes mid-copy', async () => {
            failPart = 3;

            await expect(copy(true)).rejects.toEqual(expect.any(SourceChangedError));

            expect(names()).toContain('AbortMultipartUploadCommand');
            expect(names()).not.toContain('CompleteMultipartUploadCommand');
            expect(names()).not.toContain('DeleteObjectCommand');
        });

        it('aborts the upload when the subscription is torn down', async () => {
            let reached!: () => void;
            const partReached = new Promise<void>(resolve => { reached = resolve; });
            holdParts = () => reached();

            const sub = service.copyObject(sd, big(), 'bucket', 'a/renamed.bin', true).subscribe({ error: () => { } });
            await partReached;
            sub.unsubscribe();
            await new Promise(resolve => setTimeout(resolve));

            expect(sent.filter(s => s.name === 'UploadPartCopyCommand').every(s => s.signal!.aborted)).toBe(true);
            expect(names()).toContain('AbortMultipartUploadCommand');
            expect(names()).not.toContain('DeleteObjectCommand');
        });

        it('keeps the single CopyObject at exactly 5 GiB', async () => {
            await firstValueFrom(service.copyObject(sd, { ...big(), size: MAX_SINGLE_COPY_BYTES }, 'bucket', 'a/renamed.bin', false));

            expect(names()).toEqual(['CopyObjectCommand']);
        });
    });
    // Properties sends an edited Expires as text; the SDK serializes the header from a Date only.
    it('saves an edited Expires as a Date, and leaves other fields as sent', async () => {
        await service.saveMetadataAsync(sd, 'a/x.txt', {
            metadata: [
                { key: 'Expires', value: 'Sat, 02 Jan 2027 00:00:00 GMT' },
                { key: 'ContentType', value: 'text/plain' },
            ],
            userMetadata: [{ key: 'owner', value: 'ops' }],
        });

        const input = vi.mocked(sendSpy).mock.lastCall[0].input;
        expect(input.Expires).toEqual(new Date(Date.UTC(2027, 0, 2)));
        expect(input.ContentType).toBe('text/plain');
        expect(input.Metadata).toEqual({ owner: 'ops' });
        expect(input.MetadataDirective).toBe('REPLACE');
    });
});

describe('sameEndpoint', () => {
    const at = (serviceEndpoint: string, region?: string) => ({ serviceEndpoint, region } as any);

    it('ignores case, a missing scheme and an explicit default port', () => {
        expect(sameEndpoint(at('MinIO.example:9000'), at('https://minio.example:9000'))).toBe(true);
    });

    // Any difference at all means no block — that is the price of not doing namespace research.
    it('does not equate two spellings of one provider', () => {
        expect(sameEndpoint(at('s3.wasabisys.com'), at('s3.eu-central-1.wasabisys.com'))).toBe(false);
        expect(sameEndpoint(at('http://minio.example'), at('https://minio.example'))).toBe(false);
    });

    // Only AWS may leave the endpoint blank — every other provider requires one — and AWS
    // bucket names are unique worldwide, so one bucket and key is one object.
    it('treats two blank endpoints as one storage', () => {
        expect(sameEndpoint(at(''), at(''))).toBe(true);
        expect(sameEndpoint(at('', 'eu-west-1'), at('', 'us-east-1'))).toBe(true);
    });

    // Bucket names are unique per partition, not across them, so a blank endpoint in
    // China or GovCloud names a different server than a blank endpoint in commercial AWS.
    it('separates blank endpoints in different AWS partitions', () => {
        expect(sameEndpoint(at('', 'us-east-1'), at('', 'cn-north-1'))).toBe(false);
        expect(sameEndpoint(at('', 'us-east-1'), at('', 'us-gov-west-1'))).toBe(false);
        expect(sameEndpoint(at('', 'cn-north-1'), at('', 'cn-northwest-1'))).toBe(true);
    });

    it('does not equate a blank endpoint with an explicit one', () => {
        expect(sameEndpoint(at(''), at('s3.wasabisys.com'))).toBe(false);
    });

    it('never equates an endpoint it cannot build a URL from', () => {
        expect(sameEndpoint(at('ftp://nope'), at('ftp://nope'))).toBe(false);
    });
});
