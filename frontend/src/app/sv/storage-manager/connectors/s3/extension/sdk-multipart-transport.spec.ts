import { firstValueFrom, lastValueFrom, of } from 'rxjs';
import { AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, PutObjectCommand, UploadPartCommand, } from '@aws-sdk/client-s3';
import { copySourceOf, SdkMultipartTransport, writeThroughSdk } from './sdk-multipart-transport';
import { MultipartPipelineService } from '../multipart-pipeline.service';
import { EtagUnreadableError } from '../../../service/multipart-errors';
import { MULTIPART_THRESHOLD_BYTES } from '../../../service/multipart-plan';
import { MultipartTransferRequest } from '../../../service/dto/multipart';
import { InFlightUploadsService } from '../../../service/in-flight-uploads.service';
import { spyObj } from '../../../../../../testing/spy-obj';

const SCOPE = { connectionId: 'c1', rootId: 'bucket' } as any;

function fakeClient(answer: (command: any) => any = () => ({})) {
    const sent: {
        command: any;
        options: any;
    }[] = [];
    return {
        sent,
        client: {
            send: (command: any, options: any) => {
                sent.push({ command, options });
                return Promise.resolve(answer(command));
            },
        } as any,
    };
}

describe('SdkMultipartTransport', () => {

    it('opens the upload with the object attributes and answers its id', async () => {
        const { client, sent } = fakeClient(() => ({ UploadId: 'u-1' }));

        const id = await firstValueFrom(new SdkMultipartTransport(client).create(SCOPE, 'k', {
            contentType: 'image/png', cacheControl: 'max-age=1', userMetadata: { owner: 'ada' },
        }));

        expect(id).toBe('u-1');
        expect(sent[0].command).toBeInstanceOf(CreateMultipartUploadCommand);
        expect(sent[0].command.input).toEqual(expect.objectContaining({
            Bucket: 'bucket', Key: 'k', ContentType: 'image/png', CacheControl: 'max-age=1',
            Metadata: { owner: 'ada' },
        }));
    });

    it('refuses an upload S3 opened without an id', async () => {
        const { client } = fakeClient(() => ({}));

        await expect(firstValueFrom(new SdkMultipartTransport(client).create(SCOPE, 'k'))).rejects.toThrowError(/multipart/);
    });

    it('needs nothing prepared: every part is signed as it is sent', async () => {
        const { client, sent } = fakeClient();

        const parts = await firstValueFrom(new SdkMultipartTransport(client).prepare(SCOPE, 'k', 'u-1', [3, 1]));

        expect(parts).toEqual([{ partNumber: 3, url: '' }, { partNumber: 1, url: '' }]);
        expect(sent).toEqual([]);
    });

    it('sends a Blob part as it is, and reports it once it has landed', async () => {
        const { client, sent } = fakeClient(() => ({ ETag: '"p2"' }));
        const body = new Blob([new Uint8Array(3)]);
        const reported: number[] = [];

        const done = await firstValueFrom(new SdkMultipartTransport(client)
            .put(SCOPE, 'k', 'u-1', { partNumber: 2, url: '' }, body, { partNumber: 2, start: 10, end: 13 }, loaded => reported.push(loaded)));

        expect(done).toEqual({ partNumber: 2, eTag: '"p2"' });
        expect(sent[0].command).toBeInstanceOf(UploadPartCommand);
        expect(sent[0].command.input).toEqual(expect.objectContaining({
            Bucket: 'bucket', Key: 'k', UploadId: 'u-1', PartNumber: 2,
        }));
        expect(sent[0].command.input.Body).toBe(body);
        expect(reported).toEqual([3]);
    });

    it('refuses a part whose ETag S3 did not return', async () => {
        const { client } = fakeClient(() => ({}));

        await expect(firstValueFrom(new SdkMultipartTransport(client)
            .put(SCOPE, 'k', 'u-1', { partNumber: 1, url: '' }, new Blob([]), { partNumber: 1, start: 0, end: 0 }))).rejects.toThrowError(EtagUnreadableError);
    });

    // A cancelled transfer has to reach the request in flight, or the part keeps uploading.
    it('aborts the part in flight when unsubscribed', async () => {
        let signal: AbortSignal | undefined;
        const client = { send: (_c: any, options: any) => { signal = options.abortSignal; return new Promise(() => { }); } } as any;

        new SdkMultipartTransport(client)
            .put(SCOPE, 'k', 'u-1', { partNumber: 1, url: '' }, new Blob([]), { partNumber: 1, start: 0, end: 0 })
            .subscribe().unsubscribe();

        expect(signal?.aborted).toBe(true);
    });

    it('completes with the manifest and names the object it made', async () => {
        const { client, sent } = fakeClient();

        const object = await firstValueFrom(new SdkMultipartTransport(client).complete(SCOPE, 'k', 'u-1', [
            { partNumber: 1, eTag: '"p1"' }, { partNumber: 2, eTag: '"p2"' },
        ], 7));

        expect(sent[0].command).toBeInstanceOf(CompleteMultipartUploadCommand);
        expect(sent[0].command.input.MultipartUpload.Parts).toEqual([
            { PartNumber: 1, ETag: '"p1"' }, { PartNumber: 2, ETag: '"p2"' },
        ]);
        expect(object).toEqual(expect.objectContaining({ bucket: 'bucket', key: 'k', size: 7 }));
    });

    it('aborts an upload by its id', async () => {
        const { client, sent } = fakeClient();

        await lastValueFrom(new SdkMultipartTransport(client).abort(SCOPE, 'k', 'u-1'));

        expect(sent[0].command).toBeInstanceOf(AbortMultipartUploadCommand);
        expect(sent[0].command.input).toEqual(expect.objectContaining({ UploadId: 'u-1' }));
    });
});

describe('writeThroughSdk', () => {
    const request = (size: number, over: Partial<MultipartTransferRequest> = {}): MultipartTransferRequest => ({
        scope: SCOPE, key: 'k', size, partSize: MULTIPART_THRESHOLD_BYTES, concurrency: 2,
        attributes: { contentType: 'text/plain' },
        body: range => of(new Blob([new Uint8Array(range.end - range.start)])),
        ...over,
    });

    it('writes a small object with one PutObject of the whole body', async () => {
        const { client, sent } = fakeClient();
        const progress: [
            number,
            number
        ][] = [];
        let succeeded = 0;

        const object = await firstValueFrom(writeThroughSdk(client, new MultipartPipelineService(new InFlightUploadsService()), request(10, {
            onProgress: (part, loaded) => progress.push([part, loaded]),
            onPartSucceeded: () => succeeded++,
        })));

        expect(sent.length).toBe(1);
        expect(sent[0].command).toBeInstanceOf(PutObjectCommand);
        expect(sent[0].command.input).toEqual(expect.objectContaining({
            Bucket: 'bucket', Key: 'k', ContentType: 'text/plain',
        }));
        expect(sent[0].command.input.Body.size).toBe(10);
        expect(progress).toEqual([[1, 10]]);
        expect(succeeded).toBe(1);
        expect(object.size).toBe(10);
    });

    it('writes an empty object without asking for a body', async () => {
        const { client, sent } = fakeClient();
        const body = vi.fn();

        await firstValueFrom(writeThroughSdk(client, new MultipartPipelineService(new InFlightUploadsService()), request(0, { body })));

        expect(body).not.toHaveBeenCalled();
        expect(sent[0].command.input.Body.size).toBe(0);
    });

    it('hands anything above the threshold to the pipeline over the SDK transport', () => {
        const { client } = fakeClient();
        const pipeline = spyObj<MultipartPipelineService>('MultipartPipelineService', ['run']);
        pipeline.run.mockReturnValue(of({} as any));
        const big = request(MULTIPART_THRESHOLD_BYTES + 1);

        writeThroughSdk(client, pipeline, big).subscribe();

        expect(pipeline.run).toHaveBeenCalledWith(big, expect.any(SdkMultipartTransport));
    });
});

describe('copySourceOf', () => {

    // S3 URL-decodes x-amz-copy-source: unencoded, a '%' names another object, and a
    // non-ASCII key is not a valid header value at all.
    it('encodes each segment of the key and keeps its slashes', () => {
        expect(copySourceOf('b', 'a/report%20v2 final.bin')).toBe('b/a/report%2520v2%20final.bin');
        expect(copySourceOf('b', 'видео/x.mp4')).toBe('b/%D0%B2%D0%B8%D0%B4%D0%B5%D0%BE/x.mp4');
    });

    it('leaves a plain key as it is', () => {
        expect(copySourceOf('bucket', 'a/big.bin')).toBe('bucket/a/big.bin');
    });
});
