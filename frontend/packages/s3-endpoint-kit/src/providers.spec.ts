import { getProviderTemplate, inferProviderFromEndpoint, isCanonicalHost, KnownProviderId, PROVIDER_HOST_PATTERNS, PROVIDER_TEMPLATES, providerLacksVersioning } from './providers';

describe('PROVIDER_TEMPLATES', () => {
    it('contains the eight expected providers in canonical tile order', () => {
        const ids = PROVIDER_TEMPLATES.map(t => t.id);
        expect(ids).toEqual(['aws', 'r2', 'b2', 'minio', 'ceph', 'wasabi', 'do_spaces', 'other']);
    });

    it('AWS does not require an endpoint and supports assume role', () => {
        const aws = getProviderTemplate('aws');
        expect(aws.requiresEndpoint).toBe(false);
        expect(aws.supportsAssumeRole).toBe(true);
        expect(aws.defaultPathStyle).toBe(false);
        expect(aws.defaultRegion).toBe('us-east-1');
    });

    it('Cloudflare R2 requires an endpoint, defaults to virtual-host style, and does not support assume role', () => {
        const r2 = getProviderTemplate('r2');
        expect(r2.label).toBe('Cloudflare R2');
        expect(r2.requiresEndpoint).toBe(true);
        expect(r2.defaultPathStyle).toBe(false);
        expect(r2.supportsAssumeRole).toBe(false);
    });

    it('Backblaze B2 requires an endpoint, defaults to virtual-host style, and does not support assume role', () => {
        const b2 = getProviderTemplate('b2');
        expect(b2.label).toBe('Backblaze B2');
        expect(b2.requiresEndpoint).toBe(true);
        expect(b2.defaultPathStyle).toBe(false);
        expect(b2.supportsAssumeRole).toBe(false);
    });

    // MinIO serves STS (AssumeRole) at its own endpoint.
    it('MinIO requires an endpoint, defaults to path-style, and supports assume role', () => {
        const minio = getProviderTemplate('minio');
        expect(minio.requiresEndpoint).toBe(true);
        expect(minio.defaultPathStyle).toBe(true);
        expect(minio.supportsAssumeRole).toBe(true);
    });

    // Ceph RGW: self-hosted like MinIO, path-style always works, and RGW answers STS itself.
    it('Ceph requires an endpoint, defaults to path-style, and supports assume role', () => {
        const ceph = getProviderTemplate('ceph');
        expect(ceph.label).toBe('Ceph');
        expect(ceph.requiresEndpoint).toBe(true);
        expect(ceph.defaultPathStyle).toBe(true);
        expect(ceph.supportsAssumeRole).toBe(true);
        expect(ceph.endpointExample).toBeUndefined();
    });

    // AWS and Ceph RGW assume a named role; MinIO's AssumeRole takes none.
    it('requires a role ARN for assume role on AWS and Ceph only', () => {
        expect(PROVIDER_TEMPLATES.filter(t => t.roleArnRequired).map(t => t.id)).toEqual(['aws', 'ceph']);
    });

    it('Wasabi requires an endpoint and carries no region default', () => {
        const wasabi = getProviderTemplate('wasabi');
        expect(wasabi.requiresEndpoint).toBe(true);
        expect(wasabi.defaultRegion).toBeUndefined();
    });

    it('hosted providers carry a host-shape example; AWS and self-hosted ones none', () => {
        expect(PROVIDER_TEMPLATES.map(t => [t.id, t.endpointExample])).toEqual([
            ['aws', undefined],
            ['r2', '<account-id>.r2.cloudflarestorage.com'],
            ['b2', 's3.<region>.backblazeb2.com'],
            ['minio', undefined],
            ['ceph', undefined],
            ['wasabi', 's3.<region>.wasabisys.com'],
            ['do_spaces', '<region>.digitaloceanspaces.com'],
            ['other', undefined],
        ]);
    });

    it('Other supports assume role for advanced users', () => {
        expect(getProviderTemplate('other').supportsAssumeRole).toBe(true);
    });

    // Self-hosted servers and IP endpoints rarely resolve bucket.<host>; a provider that needs
    // virtual-host addressing has a template of its own.
    it('Other defaults to path-style', () => {
        expect(getProviderTemplate('other').defaultPathStyle).toBe(true);
    });

    it('getProviderTemplate falls back to AWS for unknown ids', () => {
        expect(getProviderTemplate('unknown' as any).id).toBe('aws');
    });
});

describe('PROVIDER_HOST_PATTERNS', () => {
    it('exports an entry for each known provider', () => {
        expect(Object.keys(PROVIDER_HOST_PATTERNS).sort()).toEqual(['aws', 'b2', 'do_spaces', 'r2', 'wasabi']);
    });

    it('keys every entry by its own id', () => {
        for (const [key, pattern] of Object.entries(PROVIDER_HOST_PATTERNS)) {
            expect(pattern.id).toBe(key as any);
        }
    });
});

// Neither record's type ties it to the other's key set. This catches adding a provider to
// one table and forgetting the second.
describe('registry consistency', () => {
    const NO_HOST_GRAMMAR = ['minio', 'ceph', 'other'];
    const templates = PROVIDER_TEMPLATES.map(t => t.id);
    const hostPatterns = Object.keys(PROVIDER_HOST_PATTERNS);

    it('gives every non-self-hosted provider a host grammar', () => {
        const expected = templates.filter(id => !NO_HOST_GRAMMAR.includes(id)).sort();
        expect([...hostPatterns].sort()).toEqual(expected);
    });

    it('declares no host grammar for providers that cannot have one', () => {
        for (const id of NO_HOST_GRAMMAR) {
            expect(Object.keys(PROVIDER_HOST_PATTERNS)).not.toContain(id);
        }
    });

    it('has a form template for every provider with a host grammar', () => {
        for (const id of hostPatterns) {
            expect(templates).toContain(id as any);
        }
    });

    // nyc3 is in DO's fixed roster and matches ANY_LABEL elsewhere; 32 hex chars satisfy R2's account regex.
    it('every endpoint example is a canonical host under its own grammar', () => {
        for (const t of PROVIDER_TEMPLATES.filter(t => t.endpointExample)) {
            const pattern = PROVIDER_HOST_PATTERNS[t.id as KnownProviderId];
            expect(pattern, `${t.id} has an example but no host grammar`).toBeDefined();
            if (!pattern)
                continue;
            const host = t.endpointExample
                .replace('<region>', 'nyc3')
                .replace('<account-id>', 'a'.repeat(32));
            expect(isCanonicalHost(host, pattern), `${t.id}: ${host}`).toBe(true);
        }
    });
});

describe('inferProviderFromEndpoint', () => {
    it('defaults to aws for an empty endpoint', () => {
        expect(inferProviderFromEndpoint('')).toBe('aws');
        expect(inferProviderFromEndpoint(null)).toBe('aws');
        expect(inferProviderFromEndpoint(undefined)).toBe('aws');
    });

    it('identifies each known provider from a canonical endpoint', () => {
        expect(inferProviderFromEndpoint('https://s3.us-east-1.amazonaws.com')).toBe('aws');
        expect(inferProviderFromEndpoint('https://nyc3.digitaloceanspaces.com')).toBe('do_spaces');
        expect(inferProviderFromEndpoint('https://abc.r2.cloudflarestorage.com')).toBe('r2');
        expect(inferProviderFromEndpoint('https://s3.us-west-001.backblazeb2.com')).toBe('b2');
        expect(inferProviderFromEndpoint('https://s3.wasabisys.com')).toBe('wasabi');
    });

    it('identifies the provider from a bucket-scoped endpoint', () => {
        expect(inferProviderFromEndpoint('https://mybucket.nyc3.digitaloceanspaces.com')).toBe('do_spaces');
    });

    it('returns other for an unknown host', () => {
        expect(inferProviderFromEndpoint('https://minio.example.com')).toBe('other');
    });

    // Suffix-boundary matching, not substring: a lookalike host must not be trusted as Wasabi.
    it('does not match a provider name embedded in an attacker-controlled host', () => {
        expect(inferProviderFromEndpoint('https://wasabisys.com.attacker.com')).toBe('other');
    });
});

describe('providerLacksVersioning', () => {
    it('is true for R2 alone, which documents no bucket versioning', () => {
        expect(providerLacksVersioning('0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com')).toBe(true);
        expect(providerLacksVersioning('0123456789abcdef0123456789abcdef.eu.r2.cloudflarestorage.com')).toBe(true);
        expect(providerLacksVersioning('')).toBe(false);
        expect(providerLacksVersioning('s3.us-west-004.backblazeb2.com')).toBe(false);
        expect(providerLacksVersioning('minio.example.com:9000')).toBe(false);
    });
});
