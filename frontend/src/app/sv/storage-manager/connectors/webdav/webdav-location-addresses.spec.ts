import { webDavLocationAddresses } from './webdav-location-addresses';

describe('webDavLocationAddresses', () => {
    const base = 'https://cloud.example.com/remote.php/dav/files/ann';

    it('copies a folder as its URL, each name encoded, with the folder path and server address', () => {
        expect(webDavLocationAddresses(base, 'Team docs/2026/')).toEqual({
            full: { text: 'https://cloud.example.com/remote.php/dav/files/ann/Team%20docs/2026/', label: 'Copy URL' },
            key: { text: 'Team docs/2026/', label: 'Copy folder path' },
            root: { text: base, label: 'Copy server address' },
        });
    });

    it('has no folder path at the root', () => {
        expect(webDavLocationAddresses('https://cloud.example.com/dav', '')).toEqual({
            full: { text: 'https://cloud.example.com/dav/', label: 'Copy URL' },
            root: { text: 'https://cloud.example.com/dav', label: 'Copy server address' },
        });
    });

    it('encodes a name that would otherwise end the path early', () => {
        expect(webDavLocationAddresses(base, 'a#b/c?d/').full.text).toBe(`${base}/a%23b/c%3Fd/`);
    });
});
