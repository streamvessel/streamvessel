import { encodeKeyPath, isAwsConnection, listingProbeUrl, objectProbeUrl, probeBaseUrl } from './exposure-probe-url';

describe('exposure probe URL', () => {

    describe('isAwsConnection', () => {
        it('reads a blank endpoint as AWS — that is what the SDK does with one', () => {
            expect(isAwsConnection('')).toBe(true);
            expect(isAwsConnection('   ')).toBe(true);
            expect(isAwsConnection(undefined)).toBe(true);
        });

        it('reads an amazonaws.com host as AWS, and a look-alike as not', () => {
            expect(isAwsConnection('https://s3.eu-west-1.amazonaws.com')).toBe(true);
            expect(isAwsConnection('https://notamazonaws.com')).toBe(false);
            expect(isAwsConnection('https://minio.local:9000')).toBe(false);
        });
    });

    describe('probeBaseUrl', () => {
        it('builds the regional virtual host for a blank-endpoint AWS connection', () => {
            expect(probeBaseUrl({ serviceEndpoint: '' }, 'my-bucket', 'eu-west-2'))
                .toBe('https://my-bucket.s3.eu-west-2.amazonaws.com');
        });

        it('builds the regional virtual host from the resolved region, not the endpoint AWS carries', () => {
            expect(probeBaseUrl({ serviceEndpoint: 'https://s3.us-east-1.amazonaws.com' }, 'b', 'ap-south-1'))
                .toBe('https://b.s3.ap-south-1.amazonaws.com');
        });

        it('builds a China bucket under amazonaws.com.cn, the only host that serves it', () => {
            expect(probeBaseUrl({ serviceEndpoint: '' }, 'b', 'cn-north-1'))
                .toBe('https://b.s3.cn-north-1.amazonaws.com.cn');
            expect(probeBaseUrl({ serviceEndpoint: '' }, 'b', 'cn-northwest-1'))
                .toBe('https://b.s3.cn-northwest-1.amazonaws.com.cn');
        });

        it('builds an EU Sovereign Cloud bucket under amazonaws.eu', () => {
            expect(probeBaseUrl({ serviceEndpoint: '' }, 'b', 'eusc-de-east-1'))
                .toBe('https://b.s3.eusc-de-east-1.amazonaws.eu');
        });

        // Knowingly on the commercial suffix: the ISO partitions are air-gapped, so the right
        // host would answer nothing either. Pinned so the decision is visible if it changes.
        it('leaves the air-gapped ISO regions on the commercial suffix', () => {
            expect(probeBaseUrl({ serviceEndpoint: '' }, 'b', 'us-iso-east-1'))
                .toBe('https://b.s3.us-iso-east-1.amazonaws.com');
        });

        it('builds a GovCloud bucket at its own regional host', () => {
            expect(probeBaseUrl({ serviceEndpoint: '' }, 'b', 'us-gov-west-1'))
                .toBe('https://b.s3.us-gov-west-1.amazonaws.com');
        });

        it('leaves a commercial region exactly as it was', () => {
            expect(probeBaseUrl({ serviceEndpoint: '' }, 'b', 'us-east-1'))
                .toBe('https://b.s3.us-east-1.amazonaws.com');
            expect(probeBaseUrl({ serviceEndpoint: '' }, 'b', 'eu-central-1'))
                .toBe('https://b.s3.eu-central-1.amazonaws.com');
        });

        it('refuses to guess a host when an AWS connection has no resolved region', () => {
            // The whole point: an empty string here would be fetched as the app's own page,
            // which answers 200 and would read as a world-readable bucket.
            expect(probeBaseUrl({ serviceEndpoint: '' }, 'my-bucket', undefined)).toBe('');
            expect(probeBaseUrl({ serviceEndpoint: 'https://s3.amazonaws.com' }, 'my-bucket')).toBe('');
        });

        it('addresses a custom endpoint virtual-host style', () => {
            expect(probeBaseUrl({ serviceEndpoint: 'https://s3.example.com', pathStyle: false }, 'b'))
                .toBe('https://b.s3.example.com:443');
        });

        it('addresses a custom endpoint path style', () => {
            expect(probeBaseUrl({ serviceEndpoint: 'http://minio.local:9000', pathStyle: true }, 'b'))
                .toBe('http://minio.local:9000/b');
        });

        it('answers nothing for an endpoint that cannot be built', () => {
            // An IP host cannot serve virtual-host style, so buildServiceUrl returns ''.
            expect(probeBaseUrl({ serviceEndpoint: 'http://127.0.0.1:4566', pathStyle: false }, 'b')).toBe('');
        });

        it('answers nothing for an endpoint whose protocol buildServiceUrl throws on', () => {
            expect(probeBaseUrl({ serviceEndpoint: 'ftp://files.example.com', pathStyle: true }, 'b')).toBe('');
        });

        it('answers nothing without a bucket', () => {
            expect(probeBaseUrl({ serviceEndpoint: 'https://s3.example.com' }, '', 'eu-west-1')).toBe('');
        });
    });

    // AWS serves *.s3.<region>.<suffix>, a wildcard one label deep. A dotted bucket as a virtual
    // host would be two labels, which that certificate does not cover, so both probes would fail
    // the TLS handshake — this is the P2 fix. A dotless bucket must stay virtual-hosted,
    // so the fix does not over-apply to every bucket.
    describe('probeBaseUrl: a dotted AWS bucket is addressed path-style', () => {
        it('puts a dotted bucket in the path, not the host', () => {
            expect(probeBaseUrl({ serviceEndpoint: '' }, 'my.bucket', 'eu-west-2'))
                .toBe('https://s3.eu-west-2.amazonaws.com/my.bucket');
        });

        it('leaves a dotless bucket virtual-hosted, unchanged', () => {
            expect(probeBaseUrl({ serviceEndpoint: '' }, 'my-bucket', 'eu-west-2'))
                .toBe('https://my-bucket.s3.eu-west-2.amazonaws.com');
        });

        // The part a reviewer would doubt: that the path-style base still composes correctly
        // with the two URL builders below, which were written for a virtual host's `…/<bucket>`
        // shape.
        it('composes the path-style base with the listing and object probe URLs', () => {
            const base = probeBaseUrl({ serviceEndpoint: '' }, 'my.bucket', 'eu-west-2');

            expect(listingProbeUrl(base))
                .toBe('https://s3.eu-west-2.amazonaws.com/my.bucket?list-type=2&max-keys=1');
            expect(objectProbeUrl(base, 'a/key.txt'))
                .toBe('https://s3.eu-west-2.amazonaws.com/my.bucket/a/key.txt');
        });

        it('still gets its partition suffix, path-style, in a non-commercial region', () => {
            expect(probeBaseUrl({ serviceEndpoint: '' }, 'my.bucket', 'cn-north-1'))
                .toBe('https://s3.cn-north-1.amazonaws.com.cn/my.bucket');
        });
    });

    // A label goes straight into the host. Anything that could end the host early steers the
    // request at a different machine, which is the steering redirects are refused to prevent.
    describe('the labels that go into the host', () => {
        it('refuses a bucket name that would re-target the request', () => {
            for (const bucket of ['evil/x', 'a?b', 'a@b', 'a b', 'a#b', 'a:b', '', '.b', 'b-']) {
                expect(probeBaseUrl({ serviceEndpoint: '' }, bucket, 'eu-west-1'), bucket).toBe('');
            }
        });

        it('refuses such a bucket name on a custom endpoint too', () => {
            expect(probeBaseUrl({ serviceEndpoint: 'https://s3.example.com' }, 'evil/x')).toBe('');
            expect(probeBaseUrl({ serviceEndpoint: 'http://minio.local:9000', pathStyle: true }, 'a?b')).toBe('');
        });

        it('allows the bucket names real providers hand out', () => {
            // A dotted name is addressed path-style, not as a subdomain — see the "dotted
            // bucket" describe block below for why and for the composed probe URLs.
            expect(probeBaseUrl({ serviceEndpoint: '' }, 'my-bucket.name', 'eu-west-1'))
                .toBe('https://s3.eu-west-1.amazonaws.com/my-bucket.name');
            expect(probeBaseUrl({ serviceEndpoint: '' }, 'My_Bucket1', 'eu-west-1'))
                .toBe('https://My_Bucket1.s3.eu-west-1.amazonaws.com');
        });

        it('refuses a region that would re-target the request', () => {
            // One of the two region sources is an x-amz-bucket-region header off the wire.
            for (const region of ['eu-west-1/../evil.com', 'a@b', 'a b', 'a.b', 'a/b']) {
                expect(probeBaseUrl({ serviceEndpoint: '' }, 'b', region), region).toBe('');
            }
        });
    });

    describe('encodeKeyPath', () => {
        it('encodes a # so the URL is not truncated into the bucket root', () => {
            expect(encodeKeyPath('notes#1.txt')).toBe('notes%231.txt');
        });

        it('encodes a ? so the URL is not truncated into the bucket root', () => {
            expect(encodeKeyPath('what?.txt')).toBe('what%3F.txt');
        });

        it('encodes a space', () => {
            expect(encodeKeyPath('my file.txt')).toBe('my%20file.txt');
        });

        it('encodes a + rather than letting it decode as a space', () => {
            expect(encodeKeyPath('a+b.txt')).toBe('a%2Bb.txt');
        });

        it('keeps the separators between segments and encodes each segment', () => {
            expect(encodeKeyPath('team a/sub#dir/what?.txt')).toBe('team%20a/sub%23dir/what%3F.txt');
        });
    });

    describe('the two probe URLs', () => {
        it('asks the bucket for one key', () => {
            expect(listingProbeUrl('https://b.s3.eu-west-1.amazonaws.com'))
                .toBe('https://b.s3.eu-west-1.amazonaws.com?list-type=2&max-keys=1');
        });

        it('asks for one object, per-segment encoded', () => {
            expect(objectProbeUrl('http://minio.local:9000/b', 'dir/a b#c.txt'))
                .toBe('http://minio.local:9000/b/dir/a%20b%23c.txt');
        });
    });
});
