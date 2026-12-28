import { inferWebDavProvider, getWebDavProviderTemplate, serverRootOf, WEBDAV_PROVIDER_TEMPLATES, } from './webdav-providers';

describe('inferWebDavProvider', () => {

    it('reads a Nextcloud or ownCloud path, which are indistinguishable here', () => {
        expect(inferWebDavProvider('https://cloud.example.com/remote.php/dav/files/alice/'))
            .toBe('nextcloud');
        expect(inferWebDavProvider('https://cloud.example.com/remote.php/webdav/')).toBe('nextcloud');
    });

    it('reads a Synology port or host', () => {
        expect(inferWebDavProvider('https://nas.example.com:5006/')).toBe('synology');
        expect(inferWebDavProvider('http://nas.example.com:5005/')).toBe('synology');
        expect(inferWebDavProvider('https://mybox.synology.me/home/')).toBe('synology');
        expect(inferWebDavProvider('https://mybox.quickconnect.to/')).toBe('synology');
    });

    it('reads a Fastmail host', () => {
        expect(inferWebDavProvider('https://myfiles.fastmail.com/')).toBe('fastmail');
    });

    it('falls back to generic, and never throws on junk', () => {
        expect(inferWebDavProvider('https://dav.example.com/share/')).toBe('generic');
        expect(inferWebDavProvider('not a url')).toBe('generic');
        expect(inferWebDavProvider('')).toBe('generic');
    });
});

describe('serverRootOf', () => {

    it('strips the WebDAV path off a Nextcloud URL', () => {
        expect(serverRootOf('https://cloud.example.com/remote.php/dav/files/alice/'))
            .toBe('https://cloud.example.com');
    });

    it('keeps a subdirectory install, which is where status.php actually lives', () => {
        expect(serverRootOf('https://host.example.com/nextcloud/remote.php/dav/files/bob/'))
            .toBe('https://host.example.com/nextcloud');
    });

    it('keeps a non-default port', () => {
        expect(serverRootOf('https://nas.example.com:5006/dav/')).toBe('https://nas.example.com:5006');
    });

    it('returns the origin when there is no remote.php to strip', () => {
        expect(serverRootOf('https://dav.example.com/share/')).toBe('https://dav.example.com');
    });

    it('returns empty for junk rather than throwing', () => {
        expect(serverRootOf('not a url')).toBe('');
    });
});

describe('templates', () => {

    it('names the secret an app password only where one exists', () => {
        expect(getWebDavProviderTemplate('nextcloud').secretLabel).toBe('App password');
        expect(getWebDavProviderTemplate('owncloud').secretLabel).toBe('App password');
        expect(getWebDavProviderTemplate('fastmail').secretLabel).toBe('App password');
        // DSM has no app passwords; calling the field one sends users hunting for it.
        expect(getWebDavProviderTemplate('synology').secretLabel).toBe('Password');
        expect(getWebDavProviderTemplate('generic').secretLabel).toBe('Password');
    });

    it('warns where the secret is an account password rather than a scoped one', () => {
        expect(getWebDavProviderTemplate('synology').secretIsAccountPassword).toBe(true);
        expect(getWebDavProviderTemplate('generic').secretIsAccountPassword).toBe(true);
        expect(getWebDavProviderTemplate('nextcloud').secretIsAccountPassword).toBe(false);
    });

    it('offers a template for every id, generic last', () => {
        expect(WEBDAV_PROVIDER_TEMPLATES.map(t => t.id))
            .toEqual(['nextcloud', 'owncloud', 'synology', 'fastmail', 'generic']);
    });

    // ownCloud Server answers /index.php/login/v2 with a 404: the flow is Nextcloud's (16+).
    it('marks only Nextcloud as having a login flow', () => {
        expect(WEBDAV_PROVIDER_TEMPLATES.filter(t => t.supportsLoginFlow).map(t => t.id))
            .toEqual(['nextcloud']);
    });
});
