import type { Mock } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { WebDavProbeService } from './webdav-probe.service';

describe('WebDavProbeService', () => {
    let service: WebDavProbeService;
    let fetchSpy: Mock;

    beforeEach(() => {
        TestBed.configureTestingModule({ providers: [WebDavProbeService] });
        service = TestBed.inject(WebDavProbeService);
        fetchSpy = vi.spyOn(window, 'fetch').mockImplementation(() => undefined);
    });

    const status = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    const options = (dav: string) => Promise.resolve(new Response('', { status: 200, headers: { DAV: dav } }));
    const dispatch = (onStatus: () => Promise<Response>, onOptions: () => Promise<Response>) => fetchSpy.mockImplementation((url: string) => url.endsWith('/status.php') ? onStatus() : onOptions());

    /**
     * Both probe requests are unauthenticated by design, so a server that protects its
     * root answers 401 with a `WWW-Authenticate: Basic` challenge. With credentials
     * included, the browser answers that challenge with its OWN native sign-in box and
     * holds the fetch open until the user deals with it — the connect dialog then sits on
     * `busy` behind a prompt the app never asked for. The e2e against a real server is the
     * behavioural guard; this pins the one option that prevents it.
     */
    it('omits credentials, so a 401 challenge cannot open the browser sign-in box', async () => {
        dispatch(() => status({ productname: 'Nextcloud' }), () => options('1'));

        await service.probe('https://cloud.example.com/remote.php/dav/files/bob/');

        expect(vi.mocked(fetchSpy).mock.calls.length).toBe(2);
        for (const [, init] of vi.mocked(fetchSpy).mock.calls) {
            expect(init.credentials).toBe('omit');
        }
    });

    it('separates ownCloud from Nextcloud by productname', async () => {
        dispatch(() => status({ installed: true, productname: 'ownCloud', version: '10.14.0' }), () => options('1, 3'));

        const result = await service.probe('https://cloud.example.com/remote.php/dav/files/bob/');

        expect(result.provider).toBe('owncloud');
        expect(result.version).toBe('10.14.0');
    });

    it('confirms Nextcloud and keeps its version', async () => {
        dispatch(() => status({ installed: true, productname: 'Nextcloud', version: '29.0.4' }), () => options('1, 3'));

        const result = await service.probe('https://cloud.example.com/remote.php/dav/files/bob/');

        expect(result.provider).toBe('nextcloud');
        expect(result.version).toBe('29.0.4');
    });

    // status.php sits at the SERVER root, which for a subdirectory install is not the origin.
    it('probes status.php at the server root, not the WebDAV path', async () => {
        dispatch(() => status({ productname: 'Nextcloud', version: '29.0.4' }), () => options('1'));

        await service.probe('https://host.example.com/nextcloud/remote.php/dav/files/bob/');

        expect(fetchSpy).toHaveBeenCalledWith('https://host.example.com/nextcloud/status.php', expect.any(Object));
    });

    it('reports locking when the DAV header advertises class 2', async () => {
        dispatch(() => Promise.reject(new Error('blocked')), () => options('1, 2, 3'));

        expect((await service.probe('https://dav.example.com/')).supportsLocking).toBe(true);
    });

    it('reports no locking when class 2 is absent', async () => {
        dispatch(() => Promise.reject(new Error('blocked')), () => options('1, 3'));

        expect((await service.probe('https://dav.example.com/')).supportsLocking).toBe(false);
    });

    // The whole point: an admin who blocks status.php must still be able to connect.
    it('falls back to the URL-shape answer when status.php is blocked', async () => {
        fetchSpy.mockReturnValue(Promise.reject(new Error('blocked')));

        const result = await service.probe('https://cloud.example.com/remote.php/dav/files/bob/');

        expect(result.provider).toBe('nextcloud');
        expect(result.version).toBeUndefined();
        expect(result.supportsLocking).toBe(false);
    });

    it('falls back when status.php answers with something that is not JSON', async () => {
        dispatch(() => Promise.resolve(new Response('<html>login</html>', { status: 200 })), () => options('1'));

        expect((await service.probe('https://dav.example.com/')).provider).toBe('generic');
    });

    it('falls back when status.php answers a redirect to a login page', async () => {
        dispatch(() => Promise.resolve(new Response('', { status: 302 })), () => options('1'));

        expect((await service.probe('https://cloud.example.com/remote.php/dav/files/bob/')).provider)
            .toBe('nextcloud');
    });

    // Says only that it is not one of the two we can name; the URL may still know better.
    it('ignores a productname it does not recognise', async () => {
        dispatch(() => status({ productname: 'Seafile', version: '11.0' }), () => options('1'));

        expect((await service.probe('https://dav.example.com/')).provider).toBe('generic');
    });

    it('reports no locking rather than throwing when OPTIONS is rejected', async () => {
        dispatch(() => status({ productname: 'Nextcloud' }), () => Promise.reject(new Error('401')));

        const result = await service.probe('https://cloud.example.com/remote.php/dav/files/bob/');

        expect(result.provider).toBe('nextcloud');
        expect(result.supportsLocking).toBe(false);
    });
});
