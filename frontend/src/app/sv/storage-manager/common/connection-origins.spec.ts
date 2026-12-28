import { connectionToOrigins, endpointHostLabel, presignedUrlToOrigins } from './connection-origins';
import { S3Connection } from '../service/dto/S3Connection';

function conn(partial: Partial<S3Connection>): S3Connection {
    return { connectionName: 'c', accessKey: 'a', secretKey: 's', serviceEndpoint: '', ...partial };
}

describe('connectionToOrigins', () => {
    it('AWS implicit endpoint (empty) → single amazonaws wildcard', () => {
        expect(connectionToOrigins(conn({ serviceEndpoint: '' })))
            .toEqual(['https://*.amazonaws.com/*']);
    });

    it('explicit amazonaws.com endpoint → single amazonaws wildcard', () => {
        expect(connectionToOrigins(conn({ serviceEndpoint: 'https://s3.eu-west-1.amazonaws.com' })))
            .toEqual(['https://*.amazonaws.com/*']);
    });

    it('Wasabi (FQDN) → host + subdomain pair (virtual-host buckets)', () => {
        expect(connectionToOrigins(conn({ serviceEndpoint: 'https://s3.wasabisys.com' })))
            .toEqual(['https://s3.wasabisys.com/*', 'https://*.s3.wasabisys.com/*']);
    });

    it('R2 (FQDN) → host + subdomain pair', () => {
        expect(connectionToOrigins(conn({ serviceEndpoint: 'https://acct.r2.cloudflarestorage.com' })))
            .toEqual(['https://acct.r2.cloudflarestorage.com/*', 'https://*.acct.r2.cloudflarestorage.com/*']);
    });

    it('MinIO over http with a port → http patterns, port dropped', () => {
        expect(connectionToOrigins(conn({ serviceEndpoint: 'http://minio.local:9000' })))
            .toEqual(['http://minio.local/*', 'http://*.minio.local/*']);
    });

    it('bare host (no scheme) defaults to https (mirrors buildServiceUrl)', () => {
        expect(connectionToOrigins(conn({ serviceEndpoint: 's3.wasabisys.com' })))
            .toEqual(['https://s3.wasabisys.com/*', 'https://*.s3.wasabisys.com/*']);
    });

    it('IPv4 MinIO endpoint → single path-style pattern, no subdomain wildcard', () => {
        expect(connectionToOrigins(conn({ serviceEndpoint: 'http://192.168.1.10:9000', pathStyle: true })))
            .toEqual(['http://192.168.1.10/*']);
    });

    it('assume-role with a custom STS endpoint adds the STS host pair', () => {
        expect(connectionToOrigins(conn({
            serviceEndpoint: 'https://s3.example.com',
            assumeRole: true,
            stsEndpoint: 'https://sts.example.com',
        }))).toEqual([
            'https://s3.example.com/*',
            'https://*.s3.example.com/*',
            'https://sts.example.com/*',
            'https://*.sts.example.com/*',
        ]);
    });

    // MinIO and Ceph answer STS at the service endpoint, which the grant already covers.
    it('assume-role with NO custom STS endpoint needs nothing beyond the service host', () => {
        expect(connectionToOrigins(conn({ serviceEndpoint: 'https://s3.example.com', assumeRole: true })))
            .toEqual([
            'https://s3.example.com/*',
            'https://*.s3.example.com/*',
        ]);
    });

    // The AWS form shows the STS field too; a host outside amazonaws.com needs its own grant.
    it('adds a custom non-AWS STS host to an AWS connection', () => {
        expect(connectionToOrigins(conn({ serviceEndpoint: '', assumeRole: true, stsEndpoint: 'https://sts.proxy.corp.example' })))
            .toEqual(['https://*.amazonaws.com/*', 'https://sts.proxy.corp.example/*', 'https://*.sts.proxy.corp.example/*']);
    });

    it('adds nothing for an AWS STS host on an AWS connection', () => {
        expect(connectionToOrigins(conn({ serviceEndpoint: '', assumeRole: true, stsEndpoint: 'sts.eu-west-1.amazonaws.com' })))
            .toEqual(['https://*.amazonaws.com/*']);
    });

    it('IPv6 MinIO endpoint → single bracketed pattern, no subdomain wildcard', () => {
        expect(connectionToOrigins(conn({ serviceEndpoint: 'http://[2001:db8::1]:9000', pathStyle: true })))
            .toEqual(['http://[2001:db8::1]/*']);
    });

    it('dedupes when the custom STS endpoint host equals the S3 endpoint host', () => {
        expect(connectionToOrigins(conn({
            serviceEndpoint: 'https://s3.example.com',
            assumeRole: true,
            stsEndpoint: 'https://s3.example.com',
        }))).toEqual(['https://s3.example.com/*', 'https://*.s3.example.com/*']);
    });

    it('a non-AWS host that merely contains "amazonaws.com" is NOT treated as AWS', () => {
        // host-suffix match, not substring — "notamazonaws.com" must be a custom endpoint
        expect(connectionToOrigins(conn({ serviceEndpoint: 'https://notamazonaws.com' })))
            .toEqual(['https://notamazonaws.com/*', 'https://*.notamazonaws.com/*']);
    });

    it('a bare amazonaws.com host (no subdomain) is treated as AWS', () => {
        expect(connectionToOrigins(conn({ serviceEndpoint: 'https://amazonaws.com' })))
            .toEqual(['https://*.amazonaws.com/*']);
    });
});

describe('presignedUrlToOrigins', () => {

    it('collapses an AWS virtual-host presign to one pattern for every bucket', () => {
        expect(presignedUrlToOrigins('https://my-bucket.s3.eu-west-1.amazonaws.com/a/b.bin?X-Amz-Signature=abc'))
            .toEqual(['https://*.amazonaws.com/*']);
    });

    it('covers a non-AWS host both ways round', () => {
        expect(presignedUrlToOrigins('https://s3.wasabisys.com/bucket/key?sig=1'))
            .toEqual(['https://s3.wasabisys.com/*', 'https://*.s3.wasabisys.com/*']);
    });

    // A match pattern carries no port; it matches any.
    it('drops a port', () => {
        expect(presignedUrlToOrigins('http://minio.local:9000/bucket/key?sig=1'))
            .toEqual(['http://minio.local/*', 'http://*.minio.local/*']);
    });

    it('gives an IP host one pattern, since it has no subdomains', () => {
        expect(presignedUrlToOrigins('http://127.0.0.1:9000/bucket/key'))
            .toEqual(['http://127.0.0.1/*']);
    });

    // The PDF viewer hands a blob: URL for a connection on this device; it has no host to grant.
    it('asks for nothing when the URL is not a web address', () => {
        expect(presignedUrlToOrigins('blob:chrome-extension://abc/123')).toEqual([]);
        expect(presignedUrlToOrigins('not a url')).toEqual([]);
    });
});

describe('endpointHostLabel', () => {
    it('returns amazonaws.com for AWS implicit endpoint', () => {
        expect(endpointHostLabel('')).toBe('amazonaws.com');
    });
    it('returns the host for an explicit endpoint', () => {
        expect(endpointHostLabel('https://s3.wasabisys.com')).toBe('s3.wasabisys.com');
    });

    it('brackets an IPv6 host', () => {
        expect(endpointHostLabel('http://[2001:db8::1]:9000')).toBe('[2001:db8::1]');
    });

    it('does not mislabel a non-AWS host that merely contains "amazonaws.com"', () => {
        expect(endpointHostLabel('https://notamazonaws.com')).toBe('notamazonaws.com');
    });
});
