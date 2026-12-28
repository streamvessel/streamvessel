import { checkCredentials, explainProviderError } from './credentials';

const AWS_KEY = 'AKIAIOSFODNN7EXAMPLE';
const AWS_SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
const R2_KEY = '0123456789abcdef0123456789abcdef';
const R2_SECRET = '0123456789abcdef'.repeat(4);
const B2_KEY = '00512f95cf4dcf0000000004z';
const B2_SECRET = 'K0041ZMxZEop4JkYUJqEei1ZSep14zz';
const DO_KEY = 'DO00ABCDEFGHIJKLMNOP';

describe('checkCredentials', () => {
    it('says nothing about keys of the selected provider\'s shape', () => {
        expect(checkCredentials('aws', AWS_KEY, AWS_SECRET)).toEqual([]);
        expect(checkCredentials('r2', R2_KEY, R2_SECRET)).toEqual([]);
        expect(checkCredentials('b2', B2_KEY, B2_SECRET)).toEqual([]);
        expect(checkCredentials('b2', '0123456789ab', B2_SECRET)).toEqual([]);
        expect(checkCredentials('do_spaces', DO_KEY, 'anything-at-all')).toEqual([]);
    });

    it('says nothing for providers with no known format', () => {
        for (const provider of ['minio', 'ceph', 'wasabi', 'other'] as const) {
            expect(checkCredentials(provider, 'admin', 'x')).toEqual([]);
        }
    });

    it('says nothing about empty fields, and ignores surrounding whitespace', () => {
        expect(checkCredentials('r2', '', null)).toEqual([]);
        expect(checkCredentials('r2', ` ${R2_KEY}\n`, R2_SECRET)).toEqual([]);
    });

    it('spots an R2 secret in the access key field', () => {
        expect(checkCredentials('r2', R2_SECRET, '')).toEqual([expect.objectContaining({
                field: 'accessKey', kind: 'secret-in-access-field',
            })]);
    });

    it('spots Cloudflare API tokens, old style only with R2 selected', () => {
        const prefixed = 'cfut_' + 'a'.repeat(48);
        expect(checkCredentials('aws', prefixed)[0]).toEqual({ field: 'accessKey', kind: 'api-token', token: 'cloudflare' });
        const oldStyle = 'Ab3_' + 'x'.repeat(36);
        expect(checkCredentials('r2', oldStyle)[0]).toEqual(expect.objectContaining({ kind: 'api-token' }));
        expect(checkCredentials('minio', oldStyle)).toEqual([]);
    });

    it('spots a DigitalOcean API token in either field', () => {
        const token = 'dop_v1_' + 'f'.repeat(64);
        expect(checkCredentials('do_spaces', DO_KEY, token)).toEqual([{ field: 'secretKey', kind: 'api-token', token: 'digitalocean' }]);
    });

    it('names the provider a key belongs to, with that provider to switch to', () => {
        expect(checkCredentials('aws', R2_KEY)).toEqual([{ field: 'accessKey', kind: 'other-provider', suggestedProvider: 'r2' }]);
        expect(checkCredentials('r2', AWS_KEY)[0].suggestedProvider).toBe('aws');
        expect(checkCredentials('aws', DO_KEY)[0].suggestedProvider).toBe('do_spaces');
        expect(checkCredentials('r2', B2_KEY)[0].suggestedProvider).toBe('b2');
    });

    it('does not name another provider when the selected one accepts any key', () => {
        expect(checkCredentials('minio', AWS_KEY)).toEqual([]);
    });

    it('describes the expected shape when nothing better is known', () => {
        expect(checkCredentials('aws', 'short', 'short')).toEqual([
            expect.objectContaining({ field: 'accessKey', kind: 'unexpected-shape' }),
            expect.objectContaining({ field: 'secretKey', kind: 'unexpected-shape' }),
        ]);
    });
});

describe('explainProviderError', () => {
    it('reads R2\'s wrong-length refusal as a malformed access key, whichever provider is selected', () => {
        const facts = { code: 'InvalidArgument', status: 400, message: 'Credential access key has length 64, should be 32' };
        expect(explainProviderError('r2', facts)).toEqual({ field: 'accessKey', code: 'MalformedAccessKey' });
        expect(explainProviderError('aws', facts)).toEqual({ field: 'accessKey', code: 'MalformedAccessKey' });
    });

    it('leaves an unrelated InvalidArgument alone', () => {
        expect(explainProviderError('r2', { code: 'InvalidArgument', status: 400, message: 'Invalid max-keys' })).toBeNull();
    });

    it('reads B2\'s malformed key id', () => {
        expect(explainProviderError('b2', { status: 400, message: 'Malformed Access Key Id' }))
            .toEqual({ field: 'accessKey', code: 'MalformedAccessKey' });
    });

    it('reads an R2 401 as rejected keys, and only on R2', () => {
        expect(explainProviderError('r2', { code: 'Unauthorized', status: 401 }))
            .toEqual({ field: 'accessKey', code: 'InvalidAccessKeyId' });
        expect(explainProviderError('aws', { code: 'Unauthorized', status: 401 })).toBeNull();
    });
});
