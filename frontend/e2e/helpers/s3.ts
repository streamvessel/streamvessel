import {
    S3Client,
    PutObjectCommand,
    ListObjectsV2Command,
    DeleteObjectsCommand,
    GetObjectCommand,
    AbortMultipartUploadCommand,
    ListMultipartUploadsCommand,
} from '@aws-sdk/client-s3';
import {
    MINISTACK_ACCESS_KEY,
    MINISTACK_DEFAULT_BUCKET,
    MINISTACK_ENDPOINT,
    MINISTACK_REGION,
    MINISTACK_SECRET_KEY,
} from '../fixtures/ministack';

// The single MiniStack S3 client factory. Replaces the duplicate definitions in
// setup/extension.setup.ts, helpers/seed.ts (deleted), and helpers/explorer.ts.
export function getMinistackS3(): S3Client {
    return new S3Client({
        endpoint: MINISTACK_ENDPOINT,
        region: MINISTACK_REGION,
        credentials: {
            accessKeyId: MINISTACK_ACCESS_KEY,
            secretAccessKey: MINISTACK_SECRET_KEY,
        },
        forcePathStyle: true,
    });
}

// Bounded, not a bare Promise.all: the bulk-seeding specs push 1100 keys and an
// unbounded fan-out exhausts the SDK's socket pool.
const SEED_CHUNK = 20;

export async function seedBucket(s3: S3Client, keys: string[], bucket = MINISTACK_DEFAULT_BUCKET): Promise<void> {
    for (let i = 0; i < keys.length; i += SEED_CHUNK) {
        await Promise.all(keys.slice(i, i + SEED_CHUNK).map(key =>
            s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: `seed:${key}` }))));
    }
}

// ListObjectsV2 and DeleteObjects take at most 1000 keys, so one round cannot empty a
// larger bucket. Each round re-lists from the start: deleting a page invalidates its token.
export async function clearBucket(s3: S3Client, bucket = MINISTACK_DEFAULT_BUCKET): Promise<void> {
    for (;;) {
        const list = await s3.send(new ListObjectsV2Command({ Bucket: bucket }));
        const keys = (list.Contents ?? []).map(o => ({ Key: o.Key! }));
        if (keys.length === 0) return;
        await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys } }));
    }
}

// Clear the bucket, then seed the given keys. Use at the top of a test so each
// run starts from a known state.
export async function resetBucketWith(s3: S3Client, keys: string[], bucket = MINISTACK_DEFAULT_BUCKET): Promise<void> {
    await clearBucket(s3, bucket);
    await seedBucket(s3, keys, bucket);
}

/** Every key in the bucket (or under `prefix`), sorted. Follows the listing past its 1000 per page. */
export async function listKeys(s3: S3Client, bucket = MINISTACK_DEFAULT_BUCKET, prefix?: string): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
        const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
        keys.push(...(page.Contents ?? []).map(o => o.Key!));
        token = page.NextContinuationToken;
    } while (token);
    return keys.sort();
}

export async function getObjectBody(s3: S3Client, key: string, bucket = MINISTACK_DEFAULT_BUCKET): Promise<string> {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return await res.Body!.transformToString();
}

/** Aborts every multipart upload MiniStack still has open on `bucket`, so a test that left one
 *  running (a stalled PUT that outran a page.close(), a failed assertion) does not haunt the
 *  next one -- clearBucket only ever sees completed objects, never an open multipart upload.
 *  A provider that refuses ListMultipartUploads (unsupported, or any other error) is read as
 *  "nothing to abort" rather than failing the hook: this runs from afterEach, where an error
 *  would mask the test's own failure. */
export async function abortAllUnfinishedUploads(s3: S3Client, bucket = MINISTACK_DEFAULT_BUCKET): Promise<void> {
    let uploads: { Key?: string; UploadId?: string }[];
    try {
        uploads = (await s3.send(new ListMultipartUploadsCommand({ Bucket: bucket }))).Uploads ?? [];
    } catch {
        return;
    }
    for (const upload of uploads) {
        await s3.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: upload.Key, UploadId: upload.UploadId }));
    }
}

