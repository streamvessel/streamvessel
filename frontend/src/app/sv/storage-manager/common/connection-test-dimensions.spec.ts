import { connectionTestDimensions, endpointKind, endpointScheme } from './connection-test-dimensions';

describe('endpointKind', () => {

    it('is none for a blank endpoint', () => {
        expect(endpointKind('')).toBe('none');
        expect(endpointKind('   ')).toBe('none');
        expect(endpointKind(undefined)).toBe('none');
    });

    it('is aws for an AWS host', () => {
        expect(endpointKind('s3.eu-west-1.amazonaws.com')).toBe('aws');
        expect(endpointKind('https://s3.amazonaws.com')).toBe('aws');
    });

    it('is localhost for loopback names and addresses', () => {
        expect(endpointKind('localhost:9000')).toBe('localhost');
        expect(endpointKind('http://minio.localhost:9000')).toBe('localhost');
        expect(endpointKind('127.0.0.1:9000')).toBe('localhost');
        expect(endpointKind('[::1]:9000')).toBe('localhost');
    });

    it('is ip_private for RFC 1918, link-local, CGNAT and unique-local addresses', () => {
        expect(endpointKind('10.0.0.5')).toBe('ip_private');
        expect(endpointKind('http://172.16.4.2:9000')).toBe('ip_private');
        expect(endpointKind('172.31.255.1')).toBe('ip_private');
        expect(endpointKind('192.168.1.20:9000')).toBe('ip_private');
        expect(endpointKind('169.254.1.1')).toBe('ip_private');
        expect(endpointKind('100.101.102.103')).toBe('ip_private');
        expect(endpointKind('[fd12:3456::1]:9000')).toBe('ip_private');
        expect(endpointKind('fe80::1')).toBe('ip_private');
    });

    it('is ip_public for any other address', () => {
        expect(endpointKind('8.8.8.8')).toBe('ip_public');
        expect(endpointKind('172.32.0.1')).toBe('ip_public');
        expect(endpointKind('100.128.0.1')).toBe('ip_public');
        expect(endpointKind('[2001:db8::1]:443')).toBe('ip_public');
    });

    it('is private_name for a single label or a private suffix', () => {
        expect(endpointKind('nas:9000')).toBe('private_name');
        expect(endpointKind('minio.local')).toBe('private_name');
        expect(endpointKind('https://s3.lan:9000')).toBe('private_name');
        expect(endpointKind('storage.corp.internal')).toBe('private_name');
        expect(endpointKind('NAS.HOME')).toBe('private_name');
        expect(endpointKind('minio.home.arpa:9000')).toBe('private_name');
    });

    it('is public_name for any other name', () => {
        expect(endpointKind('minio.example.com')).toBe('public_name');
        expect(endpointKind('abc.r2.cloudflarestorage.com')).toBe('public_name');
        expect(endpointKind('https://home.example.com')).toBe('public_name');
    });

    it('never returns the host', () => {
        const kinds = ['aws', 'public_name', 'private_name', 'ip_private', 'ip_public', 'localhost', 'none'];
        for (const endpoint of ['secret-bucket.minio.example.com', '203.0.113.9', 'acme-nas']) {
            expect(kinds).toContain(endpointKind(endpoint));
        }
    });
});

describe('endpointScheme', () => {
    it('reads an explicit scheme', () => {
        expect(endpointScheme('http://minio.local:9000')).toBe('http');
        expect(endpointScheme('HTTPS://minio.local')).toBe('https');
    });

    it('defaults to https, as the request does', () => {
        expect(endpointScheme('minio.local:9000')).toBe('https');
        expect(endpointScheme('')).toBe('https');
    });
});

describe('connectionTestDimensions', () => {
    it('reports every dimension from the connection', () => {
        expect(connectionTestDimensions({
            serviceEndpoint: 'http://192.168.1.20:9000',
            bucketPath: 'backups/2026',
            pathStyle: true,
            assumeRole: true,
            roleArn: 'arn:aws:iam::123456789012:role/r',
        }, true)).toEqual({
            assume_role: true,
            scoped: true,
            path_style: true,
            endpoint_kind: 'ip_private',
            scheme: 'http',
            auto: true,
        });
    });

    it('reports false and the AWS default for a bare connection', () => {
        expect(connectionTestDimensions({ serviceEndpoint: '' }, false)).toEqual({
            assume_role: false,
            scoped: false,
            path_style: false,
            endpoint_kind: 'none',
            scheme: 'https',
            auto: false,
        });
    });
});
