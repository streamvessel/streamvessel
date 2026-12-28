import { createServer, type Server } from 'node:http';
import { VHOST_STUB_PORT } from '../env';

/**
 * Minimal stand-in for an S3 **bucket** virtual-host endpoint.
 *
 * MiniStack can't play this role: it does not return `x-amz-bucket-region` on ListBuckets,
 * and that header is the entire signal the post-Test banner keys on for the success path.
 * (Pointing the form at 127.0.0.1 also makes provider inference return `other`, so detection
 * correctly declines.) So we reproduce the documented DO Spaces / AWS behaviour instead.
 *
 * What a real provider does when you point an S3 client at `https://<bucket>.<host>`:
 * `GET /` is ListObjects on that bucket, answered 200 with a `ListBucketResult` body and an
 * `x-amz-bucket-region` header. The SDK — which sent ListBuckets — parses that body as a
 * `ListAllMyBucketsResult` with no `<Buckets>` element, i.e. an empty list.
 *
 * Net effect in the UI: the test goes green and lists zero buckets. That is exactly the
 * silent dead end this feature exists to explain, and exactly the state that cannot be
 * reproduced against MiniStack.
 */
export type BucketVhostStub = {
    /** Every request the stub saw — assert the SDK actually reached it. */
    requests: { method: string; url: string; host?: string }[];
    close: () => Promise<void>;
};

export async function startBucketVhostStub(): Promise<BucketVhostStub> {
    const requests: BucketVhostStub['requests'] = [];

    const server: Server = createServer((req, res) => {
        requests.push({ method: req.method ?? '', url: req.url ?? '', host: req.headers.host });
        res.writeHead(200, {
            'Content-Type': 'application/xml',
            // The signal. A bucket vhost reports the region the bucket lives in.
            'x-amz-bucket-region': 'nyc3',
            'x-amz-request-id': 'e2e-bucket-vhost',
        });
        res.end(
            '<?xml version="1.0" encoding="UTF-8"?>'
            + '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
            + '<Name>mybucket</Name><Prefix></Prefix><KeyCount>0</KeyCount>'
            + '<MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>'
            + '</ListBucketResult>',
        );
    });

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(VHOST_STUB_PORT, '127.0.0.1', resolve);
    });

    return {
        requests,
        close: () => new Promise<void>(resolve => server.close(() => resolve())),
    };
}
