import { hostUnreachable } from './host-unreachable';

describe('hostUnreachable', () => {

    const form = (over: any = {}) => ({ serviceEndpoint: 'minio.local:9000', stsEndpoint: '', ...over });

    it('is silent unless the host was unreachable', () => {
        expect(hostUnreachable({ name: 'NoSuchBucket' }, form())).toBeNull();
        expect(hostUnreachable(null, form())).toBeNull();
    });

    it('names the endpoint for an unreachable storage host', () => {
        const out = hostUnreachable({ name: 'HostNameError' }, form());
        expect(out.variant).toBe('endpoint');
        expect(out.url).toBe('https://minio.local:9000');
    });

    // The scheme comes from the endpoint text; buildServiceUrl defaults to https.
    it('keeps an explicit http endpoint on http', () => {
        expect(hostUnreachable({ name: 'HostNameError' }, form({ serviceEndpoint: 'http://box.local:9000' })).url)
            .toBe('http://box.local:9000');
    });

    // AWS hides the endpoint field entirely, so there is nothing to open.
    it('uses the no-button variant when the endpoint is blank', () => {
        const out = hostUnreachable({ name: 'HostNameError' }, form({ serviceEndpoint: '' }));
        expect(out.variant).toBe('aws');
        expect(out.url).toBeNull();
    });

    // Virtual-host addressing sends the request to bucket.host, so that is the origin that
    // failed — and a wildcard certificate not covering a dotted bucket fails there while the
    // service origin loads cleanly.
    it('names the bucket host when the request went virtual-host style', () => {
        const out = hostUnreachable({ name: 'HostNameError' }, form({ serviceEndpoint: 'nyc3.digitaloceanspaces.com', bucketPath: 'my.backups/team/', pathStyle: false }));
        expect(out.url).toBe('https://my.backups.nyc3.digitaloceanspaces.com:443');
    });

    it('names the service host when the request went path style', () => {
        const out = hostUnreachable({ name: 'HostNameError' }, form({ serviceEndpoint: 'minio.local:9000', bucketPath: 'my.backups/team/', pathStyle: true }));
        expect(out.url).toBe('https://minio.local:9000');
    });

    // An IP host cannot serve virtual-host style, so buildServiceUrl returns '' for it.
    it('falls back to the service host when the bucket host is unbuildable', () => {
        const out = hostUnreachable({ name: 'HostNameError' }, form({ serviceEndpoint: '127.0.0.1:9000', bucketPath: 'backups', pathStyle: false }));
        expect(out.url).toBe('https://127.0.0.1:9000');
    });

    it('names the STS host for an unreachable assume-role service', () => {
        const out = hostUnreachable({ name: 'TypeError', phase: 'assume-role' }, form({ stsEndpoint: 'sts.mycompany.local' }));
        expect(out.variant).toBe('sts');
        expect(out.url).toBe('https://sts.mycompany.local:443');
    });

    // defaultStsEndpoint resolves to AWS's own host, which is pointless to open.
    it('falls back to the no-button variant when STS resolves to AWS', () => {
        const out = hostUnreachable({ name: 'TypeError', phase: 'assume-role' }, form({ serviceEndpoint: '', stsEndpoint: '' }));
        expect(out.variant).toBe('aws');
        expect(out.url).toBeNull();
    });

    // Off AWS a blank STS endpoint is the service endpoint (MinIO, Ceph), so that is what failed.
    it('names the service host when a non-AWS server answers STS itself', () => {
        const out = hostUnreachable({ name: 'TypeError', phase: 'assume-role' }, form({ stsEndpoint: '' }));
        expect(out.variant).toBe('sts');
        expect(out.url).toBe('https://minio.local:9000');
    });

    // Every network TypeError on the S3 paths is renamed before it reaches us, so an
    // unscoped match would diagnose a genuine code bug as an unreachable host.
    // A FIPS, dual-stack or VPC endpoint is still AWS's own address: opening it tells the
    // user nothing, and connectivity or a firewall is the useful thing to point at.
    it('uses the no-button variant for an explicitly typed AWS endpoint', () => {
        const out = hostUnreachable({ name: 'HostNameError' }, form({ serviceEndpoint: 's3-fips.us-east-1.amazonaws.com' }));

        expect(out.variant).toBe('aws');
        expect(out.url).toBeNull();
    });

    it('ignores a TypeError from anywhere but the assume-role phase', () => {
        expect(hostUnreachable({ name: 'TypeError' }, form())).toBeNull();
    });

    // A saved "Other…"/MinIO connection keeps virtual-host addressing, and a self-hosted
    // server rarely resolves bucket.<host>.
    describe('path-style offer', () => {
        const virtual = (over: any = {}) => form({ serviceEndpoint: 'minio.example.com', bucketPath: 'backups', pathStyle: false, provider: 'other', ...over });

        it('is offered for a self-hosted provider addressed virtual-host style', () => {
            expect(hostUnreachable({ name: 'HostNameError' }, virtual()).tryPathStyle).toBe(true);
            expect(hostUnreachable({ name: 'HostNameError' }, virtual({ provider: 'minio' })).tryPathStyle).toBe(true);
            expect(hostUnreachable({ name: 'HostNameError' }, virtual({ provider: 'ceph' })).tryPathStyle).toBe(true);
        });

        it('is not offered once path style is on', () => {
            expect(hostUnreachable({ name: 'HostNameError' }, virtual({ pathStyle: true })).tryPathStyle).toBeUndefined();
        });

        it('is not offered without a bucket path, which never goes virtual-host style', () => {
            expect(hostUnreachable({ name: 'HostNameError' }, virtual({ bucketPath: '' })).tryPathStyle).toBeUndefined();
        });

        it('is not offered for a hosted provider', () => {
            expect(hostUnreachable({ name: 'HostNameError' }, virtual({ provider: 'do_spaces', serviceEndpoint: 'nyc3.digitaloceanspaces.com' })).tryPathStyle).toBeUndefined();
        });

        it('is not offered for an unreachable STS host', () => {
            expect(hostUnreachable({ name: 'TypeError', phase: 'assume-role' }, virtual()).tryPathStyle).toBeUndefined();
        });
    });
});
