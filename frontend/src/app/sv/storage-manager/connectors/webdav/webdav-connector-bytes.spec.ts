import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import type { FileStat } from 'webdav';
import { WebDavConnector } from './webdav.connector';
import { WebDavClientService } from './webdav-client.service';
import { ConnectionScope } from '../../common/connection-scope';
import { spyObj } from '../../../../../testing/spy-obj';

describe('WebDavConnector reads bytes over a raw request', () => {
    let client: MockedObject<any>;
    let clients: MockedObject<WebDavClientService>;
    let connector: WebDavConnector;
    const scope: ConnectionScope = { connectionId: 'c1', rootId: '/', connector: 'webdav' };

    beforeEach(() => {
        client = spyObj<any>('WebDAVClient', ['stat']);
        clients = spyObj<WebDavClientService>('WebDavClientService', ['forConnection', 'forCredentials', 'connection', 'originsFor', 'fetchBytes']);
        clients.forConnection.mockResolvedValue(client);
        TestBed.configureTestingModule({
            providers: [WebDavConnector, { provide: WebDavClientService, useValue: clients }],
        });
        connector = TestBed.inject(WebDavConnector);
    });

    // A true stream, not a buffered ArrayBuffer wrapped in a Response: the whole point of
    // bypassing getFileContents, which buffers.
    it('hands back the response body itself, unbuffered', async () => {
        const response = new Response('hello world');
        clients.fetchBytes.mockResolvedValue(response);

        const stream = await firstValueFrom(connector.downloadStream(scope, 'docs/a.txt'));

        // The load-bearing assertion: a connector that buffered — arrayBuffer(), blob(),
        // text() — would have consumed the body before handing anything back. Asserting
        // `instanceof ReadableStream` alone would pass for a buffered round trip too.
        expect(response.bodyUsed, 'body must not be consumed').toBe(false);
        expect(stream).toBe(response.body);
        expect(await new Response(stream).text()).toBe('hello world');
    });

    it('addresses the file by its absolute id, with a leading slash', async () => {
        clients.fetchBytes.mockResolvedValue(new Response('x'));

        await firstValueFrom(connector.downloadStream(scope, 'docs/a.txt'));

        expect(clients.fetchBytes).toHaveBeenCalledWith('c1', '/docs/a.txt');
    });

    it('reads the bytes as stored, with the ETag the server sent', async () => {
        clients.fetchBytes.mockResolvedValue(new Response(new Uint8Array([0xEF, 0xBB, 0xBF, 0xE9]), { headers: { ETag: '"v1"' } }));

        const file = await firstValueFrom(connector.readFile(scope, 'a.txt'));

        // Undecoded: the BOM and the byte that is not UTF-8 are both still there.
        expect(Array.from(file.bytes)).toEqual([0xEF, 0xBB, 0xBF, 0xE9]);
        expect(file.etag).toBe('"v1"');
        // A cached copy after a conflict's Reload would carry the revision just refused.
        expect(clients.fetchBytes).toHaveBeenCalledWith('c1', '/a.txt', { cache: 'no-cache' });
    });

    // If-Match compares strongly, so a weak ETag sent back would refuse every save.
    it('keeps no weak ETag', async () => {
        clients.fetchBytes.mockResolvedValue(new Response('hello', { headers: { ETag: 'W/"v1"' } }));

        expect((await firstValueFrom(connector.readFile(scope, 'a.txt'))).etag).toBeUndefined();
    });

    it('reads no revision where the server sends none', async () => {
        clients.fetchBytes.mockResolvedValue(new Response('hello'));

        expect((await firstValueFrom(connector.readFile(scope, 'a.txt'))).etag).toBeUndefined();
    });

    // No plain URL a <video> could load would authenticate, because every request needs
    // an Authorization header.
    it('hands the viewer a blob URL rather than a link no browser could authenticate', async () => {
        clients.fetchBytes.mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));

        const result = await firstValueFrom(connector.mediaUrl(scope, 'a.mp4'));

        expect(result.presignedLink).toMatch(/^blob:/);
    });

    it('propagates a failure with its status, which is what error mapping reads', async () => {
        clients.fetchBytes.mockRejectedValue(Object.assign(new Error('404 Not Found'), { status: 404 }));

        const error: any = await firstValueFrom(connector.downloadStream(scope, 'gone.txt'))
            .catch(e => e);

        expect(error.status).toBe(404);
    });

    it('renders the properties a WebDAV stat carries', async () => {
        client.stat.mockResolvedValue({
            filename: '/a.txt', basename: 'a.txt', size: 34567, mime: 'text/plain',
            lastmod: 'Mon, 15 Sep 2026 10:00:00 GMT', etag: '"abc"', type: 'file',
        } as FileStat);

        const properties = await firstValueFrom(connector.getProperties(scope, 'a.txt'));

        expect(properties.metadata).toEqual([
            { key: 'Size', value: 34567 },
            { key: 'Last modified', value: 'Mon, 15 Sep 2026 10:00:00 GMT' },
            { key: 'Content type', value: 'text/plain' },
            { key: 'ETag', value: '"abc"' },
        ]);
        // Nothing here is settable, so setProperties refuses and this stays empty.
        expect(properties.userMetadata).toEqual([]);
    });

    it('omits properties the server did not send rather than rendering empty rows', async () => {
        client.stat.mockResolvedValue({
            filename: '/a.txt', basename: 'a.txt', size: 0, mime: '', lastmod: null,
            etag: null, type: 'file',
        } as any);

        const properties = await firstValueFrom(connector.getProperties(scope, 'a.txt'));

        expect(properties.metadata.map(m => m.key)).toEqual(['Size']);
    });
});
