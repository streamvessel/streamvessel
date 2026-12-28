import { isAccountKey, readOnlyBlobSas, sharedKeyAuthorization, SignableRequest, stringToSign } from './azure-shared-key';

// Azurite's published development key, so the vector can be re-derived anywhere.
const AZURITE_KEY = 'Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==';
const DATE = 'Fri, 25 Dec 2026 10:00:00 GMT';

const put: SignableRequest = {
    method: 'PUT',
    headers: {
        'x-ms-version': '2021-12-02', 'x-ms-date': DATE, 'x-ms-blob-type': 'BlockBlob', 'content-type': 'text/plain',
    },
    contentLength: 11,
    resourcePath: '/devstoreaccount1/devstoreaccount1/logs/a%20b.txt',
    query: {},
};

describe('SharedKey signing', () => {

    it('lays the standard headers out in their fixed order, then the x-ms- headers sorted, then the resource', () => {
        expect(stringToSign(put)).toBe('PUT\n\n\n11\n\ntext/plain\n\n\n\n\n\n\n'
            + `x-ms-blob-type:BlockBlob\nx-ms-date:${DATE}\nx-ms-version:2021-12-02\n`
            + '/devstoreaccount1/devstoreaccount1/logs/a%20b.txt');
    });

    it('leaves Content-Length empty for an empty body and appends the query decoded, sorted by name', () => {
        const get: SignableRequest = {
            method: 'GET', headers: { 'x-ms-version': '2021-12-02', 'x-ms-date': DATE }, contentLength: 0,
            resourcePath: '/acct/logs',
            query: { restype: 'container', comp: 'list', prefix: 'a b/', delimiter: '/' },
        };
        expect(stringToSign(get)).toBe('GET\n\n\n\n\n\n\n\n\n\n\n\n'
            + `x-ms-date:${DATE}\nx-ms-version:2021-12-02\n/acct/logs\ncomp:list\ndelimiter:/\nprefix:a b/\nrestype:container`);
    });

    // The expected value comes from Node's crypto over the same string, not from this code.
    it('signs with HMAC-SHA256 of the base64-decoded key', async () => {
        expect(await sharedKeyAuthorization('devstoreaccount1', AZURITE_KEY, put))
            .toBe('SharedKey devstoreaccount1:klZ/XaIUwROugwQcFClp35r0lWVpHpf6JClOqdlpJA0=');
    });

    it('tells a base64 key from a typo', () => {
        expect(isAccountKey(AZURITE_KEY)).toBe(true);
        expect(isAccountKey('not a key')).toBe(false);
        expect(isAccountKey('')).toBe(false);
    });

    // The expected signature comes from Node's crypto over the string the server signs.
    it('signs a link that reads one blob and nothing else', async () => {
        expect(await readOnlyBlobSas(AZURITE_KEY, {
            accountName: 'devstoreaccount1', container: 'logs', blob: 'a b/ü.txt',
            expiresAt: new Date('2026-12-25T10:00:00.750Z'), http: true,
        })).toEqual({
            sv: '2021-12-02', spr: 'https,http', se: '2026-12-25T10:00:00Z', sr: 'b', sp: 'r',
            sig: 'nEZziAdyhjTlr+XUEb6CA1FFwhcE7KJhzhi8YIWjYmE=',
        });
    });
});
