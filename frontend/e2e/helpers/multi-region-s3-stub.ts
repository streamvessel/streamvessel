import type { Page } from '@playwright/test';

/** bucket -> the region it actually lives in. */
export type BucketRegions = Record<string, string>;

export interface MultiRegionS3Stub {
    /** Every intercepted request, in order. */
    requests: { bucket: string | null; region: string; operation: string; body?: string }[];
}

export interface MultiRegionOptions {
    /** 403 GetBucketLocation, as a least-privilege IAM policy does. */
    denyGetBucketLocation?: boolean;
}

const AWS_ROUTE_RE = /^https:\/\/[^/]*\.?amazonaws\.com\//;

/** `<bucket>.s3.<region>.amazonaws.com`, or `s3.<region>.amazonaws.com` for ListBuckets. */
function parseHost(host: string): { bucket: string | null; region: string } {
    const labels = host.split('.');
    const s3At = labels.indexOf('s3');
    return {
        bucket: s3At > 0 ? labels.slice(0, s3At).join('.') : null,
        region: labels[s3At + 1],
    };
}

function listAllMyBuckets(buckets: string[]): string {
    const entries = buckets
        .map(name => `<Bucket><Name>${name}</Name><CreationDate>2026-01-01T00:00:00.000Z</CreationDate></Bucket>`)
        .join('');
    return '<?xml version="1.0" encoding="UTF-8"?>'
        + '<ListAllMyBucketsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
        + '<Owner><ID>e2e</ID><DisplayName>e2e</DisplayName></Owner>'
        + `<Buckets>${entries}</Buckets>`
        + '</ListAllMyBucketsResult>';
}

function listBucketResult(bucket: string, key: string): string {
    return '<?xml version="1.0" encoding="UTF-8"?>'
        + '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
        + `<Name>${bucket}</Name><Prefix></Prefix><KeyCount>1</KeyCount><MaxKeys>1000</MaxKeys>`
        + '<Delimiter>/</Delimiter><IsTruncated>false</IsTruncated>'
        + `<Contents><Key>${key}</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified>`
        + '<ETag>&quot;e2e&quot;</ETag><Size>12</Size><StorageClass>STANDARD</StorageClass></Contents>'
        + '</ListBucketResult>';
}

/**
 * Serves an AWS account whose buckets span regions — a shape MiniStack, being single-region,
 * cannot have.
 *
 * A wrong-region request is answered `301` + `x-amz-bucket-region` and deliberately **no
 * `Location`**, matching real S3: a `Location` would make the browser follow the redirect itself
 * and hide the behaviour under test. Interception is `page.route` rather than
 * `--host-resolver-rules` because the answer has to come over https on the real per-region
 * hostnames, and fulfilling a route needs no certificate for them.
 */
export async function installMultiRegionS3(
    page: Page,
    bucketRegions: BucketRegions,
    options: MultiRegionOptions = {},
): Promise<MultiRegionS3Stub> {
    const requests: MultiRegionS3Stub['requests'] = [];

    await page.route(AWS_ROUTE_RE, async route => {
        const url = new URL(route.request().url());
        const { bucket, region } = parseHost(url.hostname);
        const isLocation = url.searchParams.has('location');
        const isCreate = bucket !== null && route.request().method() === 'PUT' && (url.pathname === '/' || url.pathname === '');
        const operation = bucket === null ? 'ListBuckets'
            : isCreate ? 'CreateBucket' : (isLocation ? 'GetBucketLocation' : 'ListObjects');
        const body = route.request().postData() ?? '';
        requests.push({ bucket, region, operation, ...(isCreate && { body }) });

        const xml = (status: number, body: string, headers: Record<string, string> = {}) =>
            route.fulfill({ status, headers: { 'content-type': 'application/xml', ...headers }, body });

        if (isCreate) {
            // As S3 does: the constraint must name the region of the endpoint it was sent to,
            // and us-east-1 is spelled by leaving it out.
            const constraint = /<LocationConstraint>([^<]+)<\/LocationConstraint>/.exec(body)?.[1] ?? 'us-east-1';
            if (constraint !== region) {
                return xml(400, '<?xml version="1.0" encoding="UTF-8"?><Error><Code>IllegalLocationConstraintException</Code>'
                    + `<Message>The ${constraint} location constraint is incompatible for the region specific endpoint this request was sent to.</Message></Error>`);
            }
            bucketRegions[bucket!] = region;
            return route.fulfill({ status: 200, headers: { location: `/${bucket}` }, body: '' });
        }

        if (bucket === null) {
            // ListBuckets is region-agnostic on real S3: any regional endpoint answers in full.
            return xml(200, listAllMyBuckets(Object.keys(bucketRegions)));
        }

        const home = bucketRegions[bucket];
        if (!home) {
            return xml(404, `<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchBucket</Code><BucketName>${bucket}</BucketName></Error>`);
        }
        if (isLocation && options.denyGetBucketLocation) {
            return xml(403, '<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code></Error>');
        }
        if (region !== home) {
            return xml(301,
                '<?xml version="1.0" encoding="UTF-8"?><Error><Code>PermanentRedirect</Code>'
                + '<Message>The bucket you are attempting to access must be addressed using the specified endpoint.</Message>'
                + `<Endpoint>${bucket}.s3.${home}.amazonaws.com</Endpoint><Bucket>${bucket}</Bucket></Error>`,
                { 'x-amz-bucket-region': home });
        }
        return xml(200,
            isLocation
                ? `<?xml version="1.0" encoding="UTF-8"?><LocationConstraint xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${home}</LocationConstraint>`
                : listBucketResult(bucket, `${bucket}-file.txt`),
            { 'x-amz-bucket-region': home });
    });

    return { requests };
}
