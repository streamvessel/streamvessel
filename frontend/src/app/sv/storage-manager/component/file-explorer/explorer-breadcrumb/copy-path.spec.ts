import { addressFor, previewTail } from './copy-path';

describe('addressFor', () => {
    it('falls back to the full address where a choice has none', () => {
        const addresses = { full: { text: 's3://b/', label: 'Copy full path' }, root: { text: 'b', label: 'Copy bucket name' } };
        expect(addressFor(addresses, 'key').text).toBe('s3://b/');
        expect(addressFor(addresses, 'root').text).toBe('b');
    });
});

describe('previewTail', () => {
    it('keeps a short text whole', () => {
        expect(previewTail('cloudflare-managed-f067e062')).toBe('cloudflare-managed-f067e062');
    });

    it('cuts a long path from the front, at a folder boundary, so the folder you are in stays', () => {
        const full = 's3://cloudflare-managed-f067e062/09806319-a478-48c1-98c6-15b953a98dfe/cf-worker/20261021/';
        expect(previewTail('09806319-a478-48c1-98c6-15b953a98dfe/cf-worker/20261021/')).toBe('…/cf-worker/20261021/');
        expect(previewTail(full), 'the scheme stays, so it does not read like the key').toBe('s3://…/cf-worker/20261021/');
        expect(previewTail('https://cloud.example.com/remote.php/dav/files/ann/Team%20docs/2026/'))
            .toBe('https://…/ann/Team%20docs/2026/');
    });

    it('cuts mid-name only when one name is longer than the preview', () => {
        const name = 'a'.repeat(50) + '/';
        expect(previewTail(name)).toBe('…' + 'a'.repeat(32) + '/');
        expect(previewTail(name).length).toBe(34);
    });
});
