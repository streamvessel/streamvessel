import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, lastValueFrom, toArray } from 'rxjs';
import { AzureBlobConnector } from './azure-blob.connector';
import { AzureBlobClientService, AzureRequest } from './azure-blob-client.service';
import { AzureBlobError, azureUnreachable } from './azure-errors';
import { ConnectionScope } from '../../common/connection-scope';
import { AzureBlobConnection } from '../../service/dto/connection';
import { UploadingFile } from '../../service/dto/uploading-file';
import { FileHandle } from '../../../common/directives/file-drop-area/dropped-files';
import { WriteConflict } from '../../service/dto/stored-file';
import { DeleteStoppedError } from '../../service/dto/delete-summary';
import { MULTIPART_THRESHOLD_BYTES } from '../../service/multipart-plan';
import { BLOCK_RETRY, blockId } from './azure-block-upload';
import { spyObj } from '../../../../../testing/spy-obj';

const scope: ConnectionScope = { connectionId: 'c1', rootId: 'logs', connector: 'azure' };

function blob(name: string, size = 10, extra = ''): string {
    return `<Blob><Name>${name}</Name><Properties><Last-Modified>Fri, 11 Dec 2026 14:00:00 GMT</Last-Modified>`
        + `<Content-Length>${size}</Content-Length></Properties>${extra}</Blob>`;
}

const DIRECTORY = '<Metadata><hdi_isfolder>true</hdi_isfolder></Metadata>';

function listing(entries: string[], prefixes: string[] = [], next = ''): Response {
    return new Response(`<EnumerationResults><Blobs>${entries.join('')}`
        + prefixes.map(p => `<BlobPrefix><Name>${p}</Name></BlobPrefix>`).join('')
        + `</Blobs><NextMarker>${next}</NextMarker></EnumerationResults>`);
}

describe('AzureBlobConnector', () => {
    let client: MockedObject<AzureBlobClientService>;
    let connector: AzureBlobConnector;
    let requests: AzureRequest[];

    beforeEach(() => {
        requests = [];
        client = spyObj<AzureBlobClientService>('AzureBlobClientService',
            ['send', 'connection', 'credentials', 'blobUrl', 'shareUrl']);
        client.connection.mockResolvedValue({
            connectionId: 'c1', connectionName: 'Logs', connector: 'azure', accountName: 'acct',
            endpoint: 'https://acct.blob.core.windows.net', auth: 'sas',
        } as AzureBlobConnection);
        client.send.mockImplementation(async (_id, request) => {
            requests.push(request);
            return new Response('', { status: 201 });
        });
        TestBed.configureTestingModule({
            providers: [AzureBlobConnector, { provide: AzureBlobClientService, useValue: client }],
        });
        connector = TestBed.inject(AzureBlobConnector);
    });

    const answer = (...responses: (Response | Error)[]) => {
        client.send.mockImplementation(async (_id, request) => {
            requests.push(request);
            const next = responses.shift() ?? new Response('', { status: 201 });
            if (next instanceof Error) throw next;
            return next;
        });
    };
    const notFound = () => new AzureBlobError(404, 'BlobNotFound', 'not found');

    describe('roots', () => {
        it('is the one container the connection names', async () => {
            client.connection.mockResolvedValue({ container: 'only' } as AzureBlobConnection);
            expect(await firstValueFrom(connector.listRoots('c1'))).toEqual(['only']);
            expect(client.send).not.toHaveBeenCalled();
        });

        it('lists every container, page by page', async () => {
            answer(new Response('<EnumerationResults><Containers><Container><Name>a</Name></Container>'
                    + '<Container><Name>b</Name></Container></Containers><NextMarker>m</NextMarker></EnumerationResults>'),
                   new Response('<EnumerationResults><Containers><Container><Name>c</Name></Container></Containers>'
                    + '<NextMarker/></EnumerationResults>'));
            expect(await firstValueFrom(connector.listRoots('c1'))).toEqual(['a', 'b', 'c']);
            expect(requests[1].query!['marker']).toBe('m');
        });
    });

    describe('listing', () => {
        it('lists one level with the delimiter, folders as virtual directories and its own marker left out', async () => {
            answer(listing([blob('y=2026/'), blob('y=2026/PT1H.json', 42)], ['y=2026/m=12/']));
            const page = await firstValueFrom(connector.listItemsPage(scope, 'y=2026/'));
            expect(requests[0].query).toEqual(expect.objectContaining({
                restype: 'container', comp: 'list', prefix: 'y=2026/', delimiter: '/', maxresults: '1000', include: 'metadata',
            }));
            expect(page.rows.map(r => [r.id, r.isFolder])).toEqual([['y=2026/m=12/', true], ['y=2026/PT1H.json', false]]);
            expect(page.rows[1].size).toBe(42);
            expect(page.nextToken).toBeUndefined();
            expect('folderPermission' in page).toBe(true);
        });

        it('hands the next marker out as the token, and takes it back', async () => {
            answer(listing([blob('a.json')], [], 'next!1'), listing([blob('b.json')]));
            const first = await firstValueFrom(connector.listItemsPage(scope, ''));
            expect(first.nextToken).toBe('next!1');
            expect(requests[0].query!['prefix']).toBeUndefined();
            const second = await firstValueFrom(connector.listItemsPage(scope, '', { token: first.nextToken }));
            expect(requests[1].query!['marker']).toBe('next!1');
            expect(second.rows.map(r => r.id)).toEqual(['b.json']);
            expect('folderPermission' in second).toBe(false);
        });

        it('drains every page for listItems, never stopping at the first', async () => {
            answer(listing([blob('a.json')], [], 'm1'), listing([blob('b.json')], ['sub/']));
            const listed = await firstValueFrom(connector.listItems(scope, ''));
            expect(listed.rows.map(r => r.id)).toEqual(['a.json', 'sub/', 'b.json']);
        });

        it('shows a hierarchical namespace\'s directory blob as its folder, once', async () => {
            answer(listing([blob('dir', 0, DIRECTORY),
                            blob('empty', 0, DIRECTORY)], ['dir/']));
            const page = await firstValueFrom(connector.listItemsPage(scope, ''));
            expect(page.rows.map(r => [r.id, r.isFolder])).toEqual([['dir/', true], ['empty/', true]]);
        });
    });

    describe('item', () => {
        it('describes a file with Get Blob Properties', async () => {
            answer(new Response(null, { status: 200, headers: { 'content-length': '7', 'last-modified': 'x' } }));
            const row = await firstValueFrom(connector.item(scope, 'a/b.json'));
            expect(requests[0]).toEqual(expect.objectContaining({ method: 'HEAD', blob: 'a/b.json' }));
            expect(row).toEqual(expect.objectContaining({ id: 'a/b.json', isFolder: false, size: 7, parentId: 'a/' }));
        });

        it('finds a folder by a one-entry listing when no blob has the name', async () => {
            answer(notFound(), listing([blob('a/x.json')]));
            const row = await firstValueFrom(connector.item(scope, 'a'));
            expect(requests[1].query).toEqual(expect.objectContaining({ prefix: 'a/', maxresults: '1' }));
            expect(row).toEqual(expect.objectContaining({ id: 'a/', isFolder: true }));
        });

        it('asks only for the folder when the id carries its slash', async () => {
            answer(listing([]));
            expect(await firstValueFrom(connector.item(scope, 'a/'))).toBeUndefined();
            expect(requests.map(r => r.method)).toEqual(['GET']);
        });
    });

    it('walks a folder flat and self-drains, leaving directory blobs out', async () => {
        answer(listing([blob('a/1'), blob('a/d', 0, DIRECTORY)], [], 'm'),
               listing([blob('a/d/2')]));
        const pages = await lastValueFrom(connector.listPaged(scope, 'a').pipe(toArray()));
        expect(requests[0].query!['delimiter']).toBeUndefined();
        expect(requests[0].query!['prefix']).toBe('a/');
        expect(pages.map(p => p.files.map(f => f.key))).toEqual([['a/1'], ['a/d/2']]);
        expect(pages.map(p => p.nextContinuationToken)).toEqual(['m', undefined]);
    });

    it('creates a folder as a zero-length name/ blob', async () => {
        const created = await firstValueFrom(connector.createFolder(scope, 'a', 'b'));
        expect(requests[0]).toEqual(expect.objectContaining({
            method: 'PUT', container: 'logs', blob: 'a/b/', headers: { 'x-ms-blob-type': 'BlockBlob' },
        }));
        expect(created.key).toBe('a/b/');
    });

    it('counts a blob already gone as deleted', async () => {
        answer(notFound());
        await expect(firstValueFrom(connector.delete(scope, 'a.json'))).resolves.toBeUndefined();
    });

    describe('deletePrefix', () => {
        it('deletes every blob under the folder, page by page, reporting each page', async () => {
            answer(listing([blob('a/1'), blob('a/2')], [], 'm'), new Response(), new Response(),
                   listing([blob('a/3')]), new Response(), notFound());
            const pages: number[] = [];
            await lastValueFrom(connector.deletePrefix(scope, 'a', page => pages.push(page.count)));
            expect(requests.filter(r => r.method === 'DELETE').map(r => r.blob).sort()).toEqual(['a/1', 'a/2', 'a/3']);
            expect(pages).toEqual([2, 1]);
        });

        it('deletes directory blobs last, deepest first, the folder\'s own with them', async () => {
            answer(listing([blob('a/d', 0, DIRECTORY), blob('a/d/e', 0, DIRECTORY), blob('a/d/e/f')]), new Response(),
                   new Response(null, { headers: { 'x-ms-meta-hdi_isfolder': 'true' } }));
            await lastValueFrom(connector.deletePrefix(scope, 'a/'));
            expect(requests.filter(r => r.method === 'DELETE').map(r => r.blob)).toEqual(['a/d/e/f', 'a/d/e', 'a/d', 'a']);
        });

        it('deletes the rest when Azure refuses one blob, and then says which', async () => {
            const leased = new AzureBlobError(412, 'LeaseIdMissing', 'leased');
            answer(listing([blob('a/1'), blob('a/2')], [], 'm'), leased, new Response(),
                   listing([blob('a/3')]), new Response(), notFound());
            const gone: string[] = [];
            const run = lastValueFrom(connector.deletePrefix(scope, 'a', page => gone.push(...page.keys!)));
            await expect(run).rejects.toMatchObject({ deleted: 2, errors: [{ key: 'a/1', code: 'LeaseIdMissing' }] });
            expect(gone).toEqual(['a/2', 'a/3']);
        });

        it('sends no more once Azure stops answering', async () => {
            answer(listing(Array.from({ length: 50 }, (_, i) => blob(`a/${i}`)), [], 'm'),
                   ...Array.from({ length: 50 }, () => azureUnreachable('acct.blob.core.windows.net')));
            await expect(lastValueFrom(connector.deletePrefix(scope, 'a'))).rejects.toThrow('Could not reach');
            expect(requests.filter(r => r.method === 'DELETE').length).toBeLessThan(50);
        });

        it('is done when the token may delete the files and not read the folder', async () => {
            answer(listing([blob('a/1')]), new Response(), new AzureBlobError(403, 'AuthorizationPermissionMismatch', 'no'));
            await expect(lastValueFrom(connector.deletePrefix(scope, 'a'))).resolves.toBe(1);
        });

        it('stops between pages when asked', async () => {
            const stop = { requested: false };
            answer(listing([blob('a/1')], [], 'm'), new Response());
            const run = lastValueFrom(connector.deletePrefix(scope, 'a', () => stop.requested = true, stop));
            await expect(run).rejects.toBeInstanceOf(DeleteStoppedError);
            expect(requests.filter(r => r.method === 'GET')).toHaveLength(1);
        });
    });

    describe('copy', () => {
        const source = { bucket: 'logs', key: 'a.json', size: 5, lastModified: '' };

        beforeEach(() => client.credentials.mockResolvedValue(
            { accountName: 'acct', endpoint: 'e', auth: 'sas', secret: 's' }));

        it('copies within the connection with Copy Blob from the source URL, then deletes the source for a move', async () => {
            client.blobUrl.mockReturnValue('https://acct.blob.core.windows.net/logs/a.json?sig=s');
            answer(new Response(null, { status: 202, headers: { 'x-ms-copy-status': 'success' } }), new Response());
            const result = await lastValueFrom(connector.copy(scope, source, 'archive', 'b/a.json', true));
            expect(requests[0]).toEqual(expect.objectContaining({
                method: 'PUT', container: 'archive', blob: 'b/a.json',
                headers: { 'x-ms-copy-source': 'https://acct.blob.core.windows.net/logs/a.json?sig=s' },
            }));
            expect(requests[1]).toEqual(expect.objectContaining({ method: 'DELETE', container: 'logs', blob: 'a.json' }));
            expect(result.moved).toBe(true);
            expect(result.destinationObject.key).toBe('b/a.json');
        });

        it('keeps the source of a move when another write took the destination meanwhile', async () => {
            answer(
                new Response(null, { status: 202, headers: { 'x-ms-copy-status': 'pending', 'x-ms-copy-id': 'mine' } }),
                new Response(null, { headers: { 'x-ms-copy-status': 'success', 'x-ms-copy-id': 'theirs' } }));
            await expect(lastValueFrom(connector.copy(scope, source, 'archive', 'b/a.json', true))).rejects.toThrow('Something else wrote');
            expect(requests.map(r => r.method)).not.toContain('DELETE');
        });

        it('keeps the source of a move when the CORS rule hides whether the copy finished', async () => {
            answer(new Response(null, { status: 202 }), new Response());
            await expect(lastValueFrom(connector.copy(scope, source, 'archive', 'b/a.json', true))).rejects.toThrow('CORS rule');
            expect(requests.map(r => r.method)).not.toContain('DELETE');
        });

        it('skips a copy onto itself', async () => {
            const result = await lastValueFrom(connector.copy(scope, source, 'logs', 'a.json', false));
            expect(result.skipped).toBe(true);
            expect(client.send).not.toHaveBeenCalled();
        });

        it('relays through the browser between two connections', async () => {
            answer(new Response('hello'), new Response('', { status: 201 }));
            const other: ConnectionScope = { connectionId: 'c2', rootId: 'x', connector: 'azure' };
            const result = await lastValueFrom(connector.copy(scope, source, 'x', 'a.json', false, other));
            expect(client.send.mock.calls.map(([id, r]) => [id, r.method])).toEqual([['c1', 'GET'], ['c2', 'PUT']]);
            expect(result.destinationObject.size).toBe(5);
        });
    });

    describe('upload', () => {
        const uploading = (key: string, file: File): UploadingFile => ({
            batchId: 'b1', storageDescriptor: scope, key, parentId: '', fileHandle: new FileHandle(file.name, file),
        });

        it('sends a small file in one Put Blob, the File itself as the body', async () => {
            const file = new File(['hello'], 'a.txt', { type: 'text/plain' });
            const outcome = await lastValueFrom(connector.upload(scope, uploading('in/a.txt', file)));
            expect(outcome.status).toBe('completed');
            expect(requests[0]).toEqual(expect.objectContaining({
                method: 'PUT', blob: 'in/a.txt', headers: { 'x-ms-blob-type': 'BlockBlob', 'content-type': 'text/plain' },
            }));
            expect(requests[0].body).toBe(file);
        });

        it('sends a large file in blocks, as slices, then commits them in order', async () => {
            const size = MULTIPART_THRESHOLD_BYTES + 1;
            const file = new File([new Uint8Array(size)], 'big.bin');
            const readings: number[] = [];
            await lastValueFrom(connector.upload(scope, uploading('big.bin', file), loaded => readings.push(loaded)));
            const blocks = requests.filter(r => r.query?.['comp'] === 'block');
            expect(blocks).toHaveLength(2);
            expect(blocks.every(r => r.body instanceof Blob)).toBe(true);
            expect(blocks.map(r => (r.body as Blob).size).sort((a, b) => a - b)).toEqual([1, MULTIPART_THRESHOLD_BYTES]);
            const commit = requests.find(r => r.query?.['comp'] === 'blocklist')!;
            const ids = blocks.map(r => r.query!['blockid']);
            expect(commit.body as string).toContain(`<Latest>${ids.find(id => atob(id!).endsWith('000001'))}</Latest>`
                + `<Latest>${ids.find(id => atob(id!).endsWith('000002'))}</Latest>`);
        });

        describe('a block that failed', () => {
            const wait = BLOCK_RETRY.baseMs;
            const big = () => uploading('big.bin', new File([new Uint8Array(MULTIPART_THRESHOLD_BYTES + 1)], 'big.bin'));
            beforeEach(() => BLOCK_RETRY.baseMs = 1);
            afterEach(() => BLOCK_RETRY.baseMs = wait);

            it.each([
                ['the connection dropped', azureUnreachable('acct.blob.core.windows.net')],
                ['a busy answer', new AzureBlobError(503, 'ServerBusy', 'busy')],
            ])('is sent again after %s', async (_cause, error) => {
                answer(error);
                await lastValueFrom(connector.upload(scope, big()));
                expect(requests.filter(r => r.query?.['comp'] === 'block')).toHaveLength(3);
            });

            it('is given up at once on a refusal', async () => {
                const refused = new AzureBlobError(403, 'AuthorizationFailure', 'no');
                answer(refused, refused);
                await expect(lastValueFrom(connector.upload(scope, big()))).rejects.toBe(refused);
                expect(requests).toHaveLength(2);
            });
        });

        it('cancels the request in flight when unsubscribed', async () => {
            let signal: AbortSignal | undefined;
            client.send.mockImplementation((_id, request) => {
                signal = request.signal;
                return new Promise(() => undefined);
            });
            const subscription = connector.upload(scope, uploading('a.txt', new File(['x'], 'a.txt'))).subscribe();
            await new Promise(resolve => setTimeout(resolve));
            subscription.unsubscribe();
            expect(signal?.aborted).toBe(true);
        });
    });

    describe('the folders a move emptied', () => {
        /** An account with a hierarchical namespace: a name to its resource type. A refusal answers a delete. */
        const account = (types: Record<string, string>, refusals: Record<string, AzureBlobError> = {}) => {
            client.send.mockImplementation(async (_id, request) => {
                requests.push(request);
                if (request.method === 'DELETE') {
                    if (refusals[request.blob!]) throw refusals[request.blob!];
                    return new Response(null, { status: 202 });
                }
                if (!(request.blob! in types)) throw notFound();
                return new Response(null, { headers: { 'x-ms-resource-type': types[request.blob!], etag: `"${request.blob}"` } });
            });
        };
        const deleted = () => requests.filter(r => r.method === 'DELETE').map(r => r.blob);

        it('are deleted deepest first, each only as the directory just seen', async () => {
            account({ a: 'directory', 'a/b': 'directory', 'a/b/c': 'directory' });

            expect(await firstValueFrom(connector.removeEmptiedFolders(scope, ['a/b/', 'a/', 'a/b/c/']))).toEqual([]);

            expect(deleted()).toEqual(['a/b/c', 'a/b', 'a']);
            expect(requests.find(r => r.method === 'DELETE')!.headers).toEqual({ 'if-match': '"a/b/c"' });
        });

        it('stay, and are named, when Azure refuses because something is in them', async () => {
            const full = new AzureBlobError(409, 'DirectoryIsNotEmpty', 'not empty');
            account({ a: 'directory', 'a/b': 'directory', 'a/c': 'directory' }, { a: full, 'a/b': full });

            expect(await firstValueFrom(connector.removeEmptiedFolders(scope, ['a/', 'a/b/', 'a/c/']))).toEqual(['a/b/', 'a/']);
            expect(deleted()).toEqual(['a/b', 'a/c', 'a']);
        });

        it('leave a file written under the name of one alone', async () => {
            account({ a: 'directory', 'a/b': 'file' });

            await firstValueFrom(connector.removeEmptiedFolders(scope, ['a/', 'a/b/']));

            expect(deleted()).toEqual(['a']);
        });

        it('cost one request where the account has no directories, even beside a file of the folder\'s name', async () => {
            answer(new Response(null, { headers: { 'x-ms-meta-hdi_isfolder': 'true', etag: '"mark"' } }));

            expect(await firstValueFrom(connector.removeEmptiedFolders(scope, ['a/', 'a/b/']))).toEqual([]);

            expect(requests.map(r => [r.method, r.blob])).toEqual([['HEAD', 'a']]);
        });

        it('stay, and are named, when the CORS rule hides the ETag', async () => {
            const seen = () => new Response(null, { headers: { 'x-ms-resource-type': 'directory' } });
            answer(seen(), seen());

            expect(await firstValueFrom(connector.removeEmptiedFolders(scope, ['a/']))).toEqual(['a/']);
            expect(deleted()).toEqual([]);
        });

        it('fail when Azure does not answer', async () => {
            answer(azureUnreachable('acct.blob.core.windows.net'));

            await expect(firstValueFrom(connector.removeEmptiedFolders(scope, ['a/']))).rejects.toThrow();
        });
    });

    it('builds fixed-length block ids', () => {
        expect(atob(blockId('abc', 7))).toBe('abc-000007');
        expect(blockId('abc', 7).length).toBe(blockId('abc', 123456).length);
    });

    describe('reads and writes', () => {
        it('reads a head with a ranged Get Blob, and an empty blob as an empty head', async () => {
            answer(new Response('abc'));
            expect((await firstValueFrom(connector.readHead(scope, 'a', 8192))).size).toBe(3);
            expect(requests[0].headers).toEqual({ 'x-ms-range': 'bytes=0-8191' });
            answer(new AzureBlobError(416, 'InvalidRange', 'range'));
            expect((await firstValueFrom(connector.readHead(scope, 'empty', 10))).size).toBe(0);
        });

        it('saves conditionally and turns a 412 into a write conflict', async () => {
            answer(new AzureBlobError(412, 'ConditionNotMet', 'changed'));
            const save = firstValueFrom(connector.writeFile(scope, 'a.json', new Blob(['{}']), 'json', '"0x1"'));
            await expect(save).rejects.toBeInstanceOf(WriteConflict);
            expect(requests[0].headers).toEqual(expect.objectContaining({ 'if-match': '"0x1"', 'content-type': 'application/json' }));
        });

        it('reads a file whole with its ETag', async () => {
            answer(new Response('hi', { headers: { etag: '"0x8D"' } }));
            const stored = await firstValueFrom(connector.readFile(scope, 'a.txt'));
            expect(new TextDecoder().decode(stored.bytes)).toBe('hi');
            expect(stored.etag).toBe('"0x8D"');
        });
    });

    it('addresses a folder by its URL under the endpoint', async () => {
        const addresses = await firstValueFrom(connector.locationAddresses(scope, 'y=2026/m 1/'));
        expect(addresses?.full.text).toBe('https://acct.blob.core.windows.net/logs/y%3D2026/m%201/');
        expect(addresses?.root?.text).toBe('logs');
    });

    it('signs a link for each file, and goes on past one it cannot sign', async () => {
        client.shareUrl.mockImplementation(async (_id, container, blob) => {
            if (blob === 'bad') { throw new Error('no'); }
            return `https://signed.example.test/${container}/${blob}`;
        });
        expect(connector.capabilities().share).toBe('presigned');
        expect(await firstValueFrom(connector.share(scope, 'a', 60))).toEqual({ presignedLink: 'https://signed.example.test/logs/a' });
        expect(client.shareUrl).toHaveBeenCalledWith(scope.connectionId, 'logs', 'a', 60);
        expect(await lastValueFrom(connector.shareBatch(scope, ['a', 'bad', 'b'], 60).pipe(toArray()))).toEqual([
            { key: 'a', presignedLink: 'https://signed.example.test/logs/a' },
            { key: 'bad', error: 'no' },
            { key: 'b', presignedLink: 'https://signed.example.test/logs/b' },
        ]);
    });
});
