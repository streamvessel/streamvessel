import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { NgZone } from '@angular/core';
import { firstValueFrom, lastValueFrom, Observable, tap, toArray } from 'rxjs';
import type { FileStat } from 'webdav';
import { WriteConflict } from '../../service/dto/stored-file';
import { WEBDAV_LARGE_FILE_BYTES, WebDavConnector } from './webdav.connector';
import { davError } from './webdav-bytes';
import { WebDavConnection } from '../../service/dto/connection';
import { WebDavClientService } from './webdav-client.service';
import { ConnectionScope } from '../../common/connection-scope';
import { S3Object } from '../../service/dto/s3-object';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { NameTakenError } from '../../service/dto/name-taken';
import { UploadingFile } from '../../service/dto/uploading-file';
import { FileHandle } from '../../../common/directives/file-drop-area/dropped-files';
import { ticksDuring, ticksFromOutside } from '../s3/testing/fake-s3-client';
import { permissionMessage } from '../../../../service/app-messages.service';
import { spyObj } from '../../../../../testing/spy-obj';

describe('WebDavConnector listings', () => {
    let client: MockedObject<any>;
    let clients: MockedObject<WebDavClientService>;
    let connector: WebDavConnector;
    const scope: ConnectionScope = { connectionId: 'c1', rootId: '/', connector: 'webdav' };
    const scoped: ConnectionScope = { ...scope, rootPrefix: 'team/' };

    const at = (filename: string, isFolder: boolean, size = 10) => ({
        filename, basename: filename.split('/').pop(), type: isFolder ? 'directory' : 'file',
        size: isFolder ? 0 : size, lastmod: 'Mon, 15 Sep 2026 10:00:00 GMT', etag: null, mime: '',
    } as FileStat);

    beforeEach(() => {
        client = spyObj<any>('WebDAVClient', ['getDirectoryContents', 'stat', 'getFileContents', 'createDirectory']);
        clients = spyObj<WebDavClientService>('WebDavClientService', ['forConnection', 'forCredentials', 'connection', 'originsFor']);
        clients.forConnection.mockResolvedValue(client);
        TestBed.configureTestingModule({
            providers: [WebDavConnector, { provide: WebDavClientService, useValue: clients }],
        });
        connector = TestBed.inject(WebDavConnector);
    });

    it('addresses a folder by the URL under its own base URL, which the breadcrumb does not show', async () => {
        clients.connection.mockResolvedValue({ baseUrl: 'https://dav.example.com/files/' } as WebDavConnection);
        const addresses = await firstValueFrom(connector.locationAddresses(scoped, 'team/My docs/'));
        expect(addresses?.full.text).toBe('https://dav.example.com/files/team/My%20docs/');
        expect(addresses?.root?.text).toBe('https://dav.example.com/files');
    });

    it('has no address when its record cannot be read', async () => {
        clients.connection.mockRejectedValue(new Error('gone'));
        expect(await firstValueFrom(connector.locationAddresses(scope, ''))).toBeUndefined();
    });

    /**
     * Still one root — there is no bucket list to offer — but it is named after the
     * server rather than being a bare '/'. The value is what the breadcrumb's first
     * segment shows, so '/' read as `s3:///photos/` once the hard-coded scheme was
     * also in play, and as a lone slash even after that was fixed.
     *
     * Safe to change only because the WEBDAV flag has never shipped on: the root id is
     * persisted into explorer_workspace, so after 3a this becomes a migration.
     */
    it('names its one root after the server, since there is no bucket list', async () => {
        clients.connection.mockResolvedValue({
            connectionId: 'c1', connectionName: 'Cloud', connector: 'webdav',
            baseUrl: 'https://cloud.example.com/remote.php/dav/files/alice/',
            username: 'alice', provider: 'nextcloud',
        } as WebDavConnection);

        expect(await firstValueFrom(connector.listRoots('c1'))).toEqual(['cloud.example.com']);
    });

    /**
     * This asserted a '/' FALLBACK until review, on the reasoning that the root is
     * display only so an unreadable record should still yield a usable breadcrumb. That
     * was right about addressing — paths run off rootPrefix — and wrong about identity:
     * sameStorage compares rootId, and ExplorerPanesService drops a pane's folder when
     * it changes. A fallback therefore answered with a DIFFERENT storage on a transient
     * failure, silently discarding the folder the user was in, and discarding it again
     * when the next load succeeded. Failing is visible and recoverable; that is not.
     */
    it('fails rather than answering with a different root it cannot stand behind', async () => {
        clients.connection.mockRejectedValue(new Error('gone'));

        await expect(firstValueFrom(connector.listRoots('c1'))).rejects.toThrow();
    });

    it('declares the surface the implemented verbs actually cover', () => {
        const caps = connector.capabilities();

        expect(caps.view).toBe(true);
        expect(caps.properties).toBe(true);
        expect(caps.download).toBe(true);
        // Each of these has a method behind it now; `write` is what un-floors the scope
        // in BucketSelectorComponent.ceiling() and so turns the whole surface on.
        expect(caps.write).toBe(true);
        expect(caps.editText).toBe(true);
        expect(caps.copy).toBe(true);
        expect(caps.move).toBe(true);
        expect(caps.delete).toBe(true);
        expect(caps.rename).toBe(true);
        // No method behind these, and saying so is the point: a capability without one
        // puts an action in the menu that fails when it is used.
        expect(caps.trash).toBe(false);
        expect(caps.export).toBe(false);
        expect(caps.addRoot).toBe(false);
        expect(caps.share).toBe('none');
        expect(caps.search).toBe('client-walk');
    });

    /**
     * The gate the row stamps exist for, from the connector's side: a connection nobody
     * restricted must leave its rows unstamped, or every write the capabilities just
     * turned on is refused at the row.
     */
    it('leaves rows unstamped for a connection nobody restricted', async () => {
        client.getDirectoryContents.mockResolvedValue([at('/docs', true), at('/a.txt', false)]);

        const rows = await firstValueFrom(connector.list(scope, ''));

        expect(rows.every(r => r.permission === undefined)).toBe(true);
    });

    it('lists a folder and completes after exactly one emission', async () => {
        client.getDirectoryContents.mockResolvedValue([at('/docs', true), at('/a.txt', false, 12)]);

        const emissions = await lastValueFrom(connector.list(scope, '').pipe(toArray()));

        expect(emissions.length).toBe(1);
        // The marker comes first; ExplorerService stamps the tree root from it.
        expect(emissions[0].map(o => o.key)).toEqual(['', 'docs/', 'a.txt']);
    });

    // A share's level reaches every row, including the marker the folder is stamped from.
    it('stamps every listed row from the connection level, which is what the views read', async () => {
        client.getDirectoryContents.mockResolvedValue([at('/docs', true), at('/a.txt', false)]);

        const rows = await firstValueFrom(connector.list({ ...scope, permission: 'READ' }, ''));

        expect(rows.every(r => r.permission === 'READ')).toBe(true);
    });

    // 'docs/' would become base 'docs//' and every name would lose a character.
    it('names a subfolder row correctly rather than truncating it', async () => {
        client.getDirectoryContents.mockResolvedValue([
            at('/docs/sub', true), at('/docs/report.pdf', false, 9),
        ]);

        const listing = await firstValueFrom(connector.listItems(scope, 'docs/'));

        expect(client.getDirectoryContents).toHaveBeenCalledWith('/docs/');
        expect(listing.rows.map(r => r.name)).toEqual(['sub', 'report.pdf']);
        expect(listing.rows.find(r => r.isFolder)!.id).toBe('docs/sub/');
    });

    /**
     * The path assertion is the point, not the names. ExplorerItem ids are ALREADY absolute
     * — `rootPrefix` is baked in by the view layer — so a connector that helpfully applies
     * toAbsoluteKey again asks the server for /team/team/docs/ and every folder on a scoped
     * connection comes back empty. Against a spy that answers the same rows whatever it is
     * handed, the names alone cannot see that; this is the most expensive defect the design
     * names, and it is invisible without reading back the argument.
     */
    it('asks the server for the id it was given, without re-applying the scope root', async () => {
        client.getDirectoryContents.mockResolvedValue([at('/team/docs/report.pdf', false, 9)]);

        const listing = await firstValueFrom(connector.listItems(scoped, 'team/docs/'));

        expect(client.getDirectoryContents).toHaveBeenCalledWith('/team/docs/');
        expect(listing.rows.map(r => r.name)).toEqual(['report.pdf']);
        expect(listing.rows[0].id).toBe('team/docs/report.pdf');
    });

    it('asks for the root of a scoped connection at its prefix, not at the server root', async () => {
        client.getDirectoryContents.mockResolvedValue([]);

        await firstValueFrom(connector.listItems(scoped, 'team/'));

        expect(client.getDirectoryContents).toHaveBeenCalledWith('/team/');
    });

    // Derived from the marker row, not overridden: an override passes this test even when
    // the marker is missing, which is how an earlier version shipped a seam doing nothing.
    it('reports the folder level from the marker row, not a hardcoded floor', async () => {
        client.getDirectoryContents.mockResolvedValue([at('/a.txt', false)]);

        const listing = await firstValueFrom(connector.listItems({ ...scope, permission: 'READ' }, ''));

        expect(listing.folderPermission).toBe('READ');
    });

    it('never renders the marker as a row of its own', async () => {
        client.getDirectoryContents.mockResolvedValue([at('/docs/a.txt', false)]);

        const listing = await firstValueFrom(connector.listItems(scope, 'docs/'));

        expect(listing.rows.map(r => r.name)).toEqual(['a.txt']);
    });

    // isFolder after mapping, not key syntax: the latter would keep the marker.
    it('drops files when asked for folders only', async () => {
        client.getDirectoryContents.mockResolvedValue([at('/docs', true), at('/a.txt', false)]);

        const listing = await firstValueFrom(connector.listItems(scope, '', { foldersOnly: true }));

        expect(listing.rows.map(r => r.name)).toEqual(['docs']);
    });

    // A depth-0 PROPFIND, stamped like the listing: what a link in a viewed file opens from.
    describe('item', () => {
        const shared: ConnectionScope = { ...scoped, permission: 'READ' };

        it('answers a file with the row its folder\'s listing would hold', async () => {
            client.stat.mockResolvedValue(at('/team/docs/a.md', false, 12));
            client.getDirectoryContents.mockResolvedValue([at('/team/docs/a.md', false, 12)]);

            const item = await firstValueFrom(connector.item(shared, 'team/docs/a.md'));

            expect(client.stat).toHaveBeenCalledWith('/team/docs/a.md');
            expect(item).toEqual((await firstValueFrom(connector.listItems(shared, 'team/docs/'))).rows[0]);
            expect([item.size, item.permission, item.isFolder]).toEqual([12, 'READ', false]);
        });

        it('answers a collection named without its slash as a folder', async () => {
            client.stat.mockResolvedValue(at('/team/docs/guide', true));

            const item = await firstValueFrom(connector.item(scoped, 'team/docs/guide'));

            expect([item.id, item.isFolder, item.name, item.parentId]).toEqual(['team/docs/guide/', true, 'guide', 'team/docs/']);
        });

        it('answers a slashed id with a collection only, never a file of that name', async () => {
            client.stat.mockResolvedValue(at('/team/docs/guide', true));
            expect((await firstValueFrom(connector.item(scoped, 'team/docs/guide/'))).isFolder).toBe(true);

            client.stat.mockResolvedValue(at('/team/docs/a.md', false, 12));
            expect(await firstValueFrom(connector.item(scoped, 'team/docs/a.md/'))).toBeUndefined();
        });

        it('answers undefined for a 404, and fails with any other refusal', async () => {
            client.stat.mockRejectedValue(Object.assign(new Error('Not Found'), { status: 404 }));
            expect(await firstValueFrom(connector.item(scoped, 'team/missing.md'))).toBeUndefined();

            client.stat.mockRejectedValue(Object.assign(new Error('Forbidden'), { status: 403 }));
            await expect(firstValueFrom(connector.item(scoped, 'team/a.md'))).rejects.toThrowError('Forbidden');
        });
    });

    /**
     * The design commits to recognising this and had no code for it. decodeURIComponent runs
     * inside one .map() over every response element, so ONE un-escaped percent sign in one
     * href rejects the whole listing with a bare URIError — no status, no response — which
     * the Explorer renders as "Could not load this folder." for the folder and every
     * correctly-named file in it, with nothing naming the file responsible.
     */
    describe('when the server sends a badly encoded name', () => {

        it('says what happened, in words the folder view will actually show', async () => {
            client.getDirectoryContents.mockRejectedValue(new URIError('URI malformed'));

            const error: any = await firstValueFrom(connector.list(scope, 'docs/')).catch(e => e);

            expect(permissionMessage(error)).toMatch(/badly encoded file name in 'docs\/'/);
            expect(permissionMessage(error)).toMatch(/percent sign/);
        });

        it('names the folder as `this folder` at the root, not as an empty quote', async () => {
            client.getDirectoryContents.mockRejectedValue(new URIError('URI malformed'));

            const error: any = await firstValueFrom(connector.list(scope, '')).catch(e => e);

            expect(error.message).toContain('in this folder');
        });

        // Only the one it can explain: anything else keeps its status, which the toasts
        // and the retry logic classify on.
        it('leaves every other failure exactly as the server raised it', async () => {
            const raised = Object.assign(new Error('503'), { status: 503 });
            client.getDirectoryContents.mockRejectedValue(raised);

            const error: any = await firstValueFrom(connector.list(scope, '')).catch(e => e);

            expect(error).toBe(raised);
            expect(permissionMessage(error)).toBeNull();
        });
    });

    it('walks ancestors from the scope root down to the folder, inclusive', async () => {
        expect((await firstValueFrom(connector.ancestors(scope, 'a/b/c/'))).map(r => r.id))
            .toEqual(['', 'a/', 'a/b/', 'a/b/c/']);
    });

    // The folder tree holds ['team/','team/a/'] and matches on id, so a chain starting at
    // '' never expands anything.
    it('starts the ancestor chain at the scope root on a scoped connection', async () => {
        expect((await firstValueFrom(connector.ancestors(scoped, 'team/a/'))).map(r => r.id))
            .toEqual(['team/', 'team/a/']);
    });

    // toBeTruthy() would pass for '/', which is what an unscoped breadcrumb root reads as.
    it('labels the scope root with the folder name on a scoped connection', async () => {
        const chain = await firstValueFrom(connector.ancestors(scoped, 'team/a/'));

        expect(chain[0].name).toBe('team');
    });

    it('answers the three members that must not throw', () => {
        expect(connector.itemCapabilities({} as any)).toEqual({});
        expect(() => connector.releaseBatch('b1')).not.toThrow();
        expect(() => connector.releaseAll()).not.toThrow();
    });

    it('refuses to share, because WebDAV has no presigned links', async () => {
        const share = firstValueFrom(connector.share(scope, 'a.txt', 3600));
        await expect(share).rejects.toBeInstanceOf(UnsupportedByConnector);
        await expect(share).rejects.toThrow(/share/);
        const shareBatch = firstValueFrom(connector.shareBatch(scope, ['a.txt'], 3600));
        await expect(shareBatch).rejects.toBeInstanceOf(UnsupportedByConnector);
        await expect(shareBatch).rejects.toThrow(/shareBatch/);
    });

    it('refuses the writes this branch has not implemented yet', async () => {
        const refusals: (() => Observable<unknown>)[] = [
            // PROPPATCH is not wired, and WebDAV exposes no settable property this app
            // shows — getProperties already returns an empty user list for that reason.
            () => connector.setProperties(scope, 'a.txt', { metadata: [], userMetadata: [] }),
        ];

        for (const op of refusals) {
            await expect(firstValueFrom(op())).rejects.toThrowError(UnsupportedByConnector);
        }
    });

    describe('unfinished uploads', () => {
        it('refuses all three: there is no multipart here', () => {
            const errors: Error[] = [];
            connector.listUnfinishedUploads(scope).subscribe({ error: e => errors.push(e) });
            connector.measureUnfinishedUpload(scope, 'k', 'u').subscribe({ error: e => errors.push(e) });
            connector.abortMultipartUpload(scope, 'k', 'u').subscribe({ error: e => errors.push(e) });

            expect(errors.length).toBe(3);
            errors.forEach(e => expect(e).toBeInstanceOf(UnsupportedByConnector));
        });
    });

    it('refuses checkExposure: there is no bucket to probe here', () => {
        let failure: Error;
        connector.checkExposure(scope).subscribe({ error: e => failure = e });

        expect(failure instanceof UnsupportedByConnector).toBe(true);
    });
});

/**
 * The folder and delete verbs, driven through the raw `send` seam rather than the library.
 *
 * The library is not usable for these: `deleteFile` discards the response, and
 * `handleResponseCode` only throws from 400 up — so a 207, which is how a collection
 * DELETE reports that it refused some members, reads as a clean success over files that
 * are still there.
 */
describe('WebDavConnector write verbs', () => {
    let clients: MockedObject<WebDavClientService>;
    let connector: WebDavConnector;
    const scope: ConnectionScope = { connectionId: 'c1', rootId: '/', connector: 'webdav' };

    const sent = () => ({
        path: vi.mocked(clients.send).mock.lastCall[1],
        init: vi.mocked(clients.send).mock.lastCall[2] as RequestInit,
    });

    // 204 and 205 are null-body statuses the Response constructor refuses a body for, and
    // 204 is what a real server answers to a DELETE.
    const answers = (status: number, body?: string) => clients.send.mockResolvedValue(new Response(body ?? null, { status }));

    /** The shape RFC 4918 § 9.6.1 gives a partial failure: only the refusals are listed. */
    const partialDelete = (...hrefs: string[]) => `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">${hrefs.map(h => `<d:response><d:href>${h}</d:href>` +
        '<d:status>HTTP/1.1 423 Locked</d:status></d:response>').join('')}
</d:multistatus>`;

    /** The caller owns the key; the handle is what the picker or the drop produced. */
    const uploading = (key: string, file: File): UploadingFile => ({
        batchId: 'b1', storageDescriptor: scope, key, parentId: '',
        fileHandle: new FileHandle(file.name, file),
    });

    beforeEach(() => {
        clients = spyObj<WebDavClientService>('WebDavClientService', [
            'forConnection', 'forCredentials', 'connection', 'originsFor', 'send', 'fetchBytes', 'urlFor'
        ]);
        clients.urlFor.mockImplementation(async (_id, path) => `https://dav.example.com/share${path}`);
        answers(204);
        TestBed.configureTestingModule({
            providers: [WebDavConnector, { provide: WebDavClientService, useValue: clients }],
        });
        connector = TestBed.inject(WebDavConnector);
    });

    it('creates a folder with MKCOL, at the folder the caller named', async () => {
        answers(201);

        const row = await firstValueFrom(connector.createFolder(scope, 'docs/', 'plans'));

        expect(trail()).toEqual(['MKCOL /docs/plans/']);
        expect(row.key).toBe('docs/plans/');
    });

    it('creates at the scope root when there is no parent folder', async () => {
        answers(201);

        await firstValueFrom(connector.createFolder(scope, '', 'plans'));

        expect(trail()).toEqual(['MKCOL /plans/']);
    });

    it('deletes a file with DELETE', async () => {
        await firstValueFrom(connector.delete(scope, 'docs/a.txt'));

        expect(sent().init.method).toBe('DELETE');
        expect(sent().path).toBe('/docs/a.txt');
    });

    /**
     * ONE request, not a walk: DELETE on a collection is recursive by specification. Its
     * caller fires a toast from `next:`, so a draining implementation would fire it once
     * per object.
     */
    it('deletes a folder with a single recursive DELETE that emits once', async () => {
        const emissions: unknown[] = [];

        await lastValueFrom(connector.deletePrefix(scope, 'docs/').pipe(tap(value => emissions.push(value))));

        expect(clients.send).toHaveBeenCalledTimes(1);
        expect(sent().path).toBe('/docs/');
        expect(emissions.length).toBe(1);
    });

    it('slashes the folder it deletes, whichever spelling it is handed', async () => {
        await firstValueFrom(connector.deletePrefix(scope, 'docs'));

        expect(sent().path).toBe('/docs/');
    });

    // The whole reason these go through `send` rather than the library.
    it('fails a delete the server only partly carried out', async () => {
        answers(207, partialDelete('/dav/docs/locked.txt', '/dav/docs/also-locked.txt'));

        const error: any = await firstValueFrom(connector.deletePrefix(scope, 'docs/'))
            .catch(e => e);

        expect(permissionMessage(error)).toContain('refused 2 items');
    });

    /** A request the server answered with `status`, as `send` rejects it. */
    const failsWith = (status: number) => Promise.reject(davError(new Response(null, { status })));
    const created = () => Promise.resolve(new Response(null, { status: 201 }));
    /** What a PROPFIND of the path finds: the stat a refused MKCOL is checked with. */
    const statSays = (type: 'directory' | 'file' | Error) => clients.forConnection.mockResolvedValue({
        stat: async () => {
            if (type instanceof Error) {
                throw type;
            }
            return { type } as FileStat;
        },
    } as never);

    /** Method and path of every request, in order — MKCOLs included. */
    const trail = () => vi.mocked(clients.send).mock.calls.map(args => `${(args[2] as RequestInit).method} ${args[1]}`);

    /**
     * The defect this exists for: a dropped folder arrives as `photos/sub/b.jpg`, and PUT
     * does not create what it writes into — RFC 4918 § 9.7.1 makes that a 409. On S3 the
     * key brings its folders into being, so nothing upstream creates them, and every row
     * of a dropped folder failed with a Retry button that could only fail again.
     */
    it('builds the collections a dropped folder needs, shallowest first', async () => {
        answers(201);

        await lastValueFrom(connector.upload(scope, uploading('photos/sub/b.jpg', new File(['x'], 'b.jpg'))));

        expect(trail()).toEqual(['MKCOL /photos/', 'MKCOL /photos/sub/', 'PUT /photos/sub/b.jpg']);
    });

    /**
     * Serially, not concurrently — MKCOL answers 409 when ITS OWN parent is missing, so
     * `photos/sub/` cannot be asked for until `photos/` exists. A spy that resolves
     * immediately cannot tell concatMap from mergeMap: both issue in subscription order
     * and both look right. Holding the first request open is what separates them.
     */
    it('waits for each collection before asking for the one inside it', async () => {
        let release: () => void = () => { };
        const held = new Promise<Response>(resolve => release = () => resolve(new Response(null, { status: 201 })));
        clients.send.mockImplementation((_id, path) => path === '/photos/' ? held : Promise.resolve(new Response(null, { status: 201 })));

        const done = lastValueFrom(connector.upload(scope, uploading('photos/sub/b.jpg', new File(['x'], 'b.jpg'))));
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(trail(), 'the inner one must wait').toEqual(['MKCOL /photos/']);
        release();
        await done;
        expect(trail()).toEqual(['MKCOL /photos/', 'MKCOL /photos/sub/', 'PUT /photos/sub/b.jpg']);
    });

    // Otherwise a 300-file folder re-walks the same two collections 300 times.
    it('does not rebuild a collection it has already made', async () => {
        answers(201);
        await lastValueFrom(connector.upload(scope, uploading('photos/a.jpg', new File(['x'], 'a.jpg'))));
        clients.send.mockClear();

        await lastValueFrom(connector.upload(scope, uploading('photos/b.jpg', new File(['x'], 'b.jpg'))));

        expect(trail()).toEqual(['PUT /photos/b.jpg']);
    });

    // The ordinary single file into the folder already on screen: no extra round trip.
    it('sends nothing extra for a key with no folder in it', async () => {
        answers(201);

        await lastValueFrom(connector.upload(scope, uploading('a.jpg', new File(['x'], 'a.jpg'))));

        expect(trail()).toEqual(['PUT /a.jpg']);
    });

    // 405 is what a server answers for MKCOL on a collection that is already there.
    it('carries on when a collection it tried to make already exists', async () => {
        clients.send.mockImplementation((_id, path, init) => (init as RequestInit).method === 'MKCOL'
            ? Promise.reject(Object.assign(new Error('Method Not Allowed'), { status: 405 }))
            : Promise.resolve(new Response(null, { status: 201 })));

        await expect(lastValueFrom(connector.upload(scope, uploading('photos/a.jpg', new File(['x'], 'a.jpg'))))).resolves.not.toThrow();
        expect(trail()).toEqual(['MKCOL /photos/', 'PUT /photos/a.jpg']);
    });

    /**
     * The upload queue runs several WebDAV files at once, so the files of one new
     * folder all arrive here before the first MKCOL has answered. Each must wait for the
     * request already in flight rather than send its own.
     */
    describe('several files of one new folder at once', () => {
        /** Holds every MKCOL open until `answer` is called; PUTs answer at once. */
        function holdMkcols() {
            const pending = new Map<string, (status: number) => void>();
            clients.send.mockImplementation((_id, path, init) => {
                if ((init as RequestInit).method !== 'MKCOL') {
                    return Promise.resolve(new Response(null, { status: 201 }));
                }
                return new Promise<Response>((resolve, reject) => pending.set(path, status => status < 400
                    ? resolve(new Response(null, { status }))
                    : reject(davError(new Response(null, { status })))));
            });
            return {
                answer: async (path: string, status = 201) => {
                    pending.get(path)!(status);
                    pending.delete(path);
                    await settle();
                },
            };
        }
        const settle = () => new Promise(resolve => setTimeout(resolve, 0));
        const start = (key: string) => {
            const outcome = { done: false, error: undefined as unknown };
            connector.upload(scope, uploading(key, new File(['x'], key.split('/').pop()!)))
                .subscribe({ complete: () => outcome.done = true, error: e => outcome.error = e });
            return outcome;
        };
        const mkcols = () => trail().filter(line => line.startsWith('MKCOL'));

        it('sends each MKCOL once for a folder of N files dropped at once', async () => {
            const server = holdMkcols();
            const files = ['a', 'b', 'c', 'd', 'e'].map(name => start(`photos/sub/${name}.jpg`));
            await settle();

            expect(mkcols()).toEqual(['MKCOL /photos/']);
            await server.answer('/photos/');
            expect(mkcols()).toEqual(['MKCOL /photos/', 'MKCOL /photos/sub/']);
            await server.answer('/photos/sub/');

            expect(mkcols()).toEqual(['MKCOL /photos/', 'MKCOL /photos/sub/']);
            expect(trail().filter(line => line.startsWith('PUT')).length).toBe(5);
            expect(files.every(f => f.done)).toBe(true);
        });

        it('fails only the files under a folder whose MKCOL failed', async () => {
            const server = holdMkcols();
            const underBad = [start('bad/a.jpg'), start('bad/sub/b.jpg')];
            const underGood = [start('good/a.jpg'), start('good/b.jpg')];
            const flat = start('top.jpg');
            await settle();

            await server.answer('/bad/', 500);
            await server.answer('/good/');

            expect(underBad.map(f => (f.error as {
                status?: number;
            })?.status)).toEqual([500, 500]);
            expect(underGood.every(f => f.done && !f.error)).toBe(true);
            expect(flat.done).toBe(true);
            expect(mkcols()).toEqual(['MKCOL /bad/', 'MKCOL /good/']);
        });

        it('tries a failed folder again for the next file that needs it', async () => {
            const server = holdMkcols();
            const first = start('bad/a.jpg');
            await settle();
            await server.answer('/bad/', 500);
            expect(first.error).toBeDefined();

            const second = start('bad/b.jpg');
            await settle();
            await server.answer('/bad/');

            expect(second.done).toBe(true);
            expect(mkcols()).toEqual(['MKCOL /bad/', 'MKCOL /bad/']);
        });

        it('keeps a shared MKCOL going while one of the files waiting on it is cancelled', async () => {
            const server = holdMkcols();
            const cancelled = connector.upload(scope, uploading('photos/a.jpg', new File(['x'], 'a.jpg')))
                .subscribe();
            const kept = start('photos/b.jpg');
            await settle();

            cancelled.unsubscribe();
            await server.answer('/photos/');

            expect(kept.done).toBe(true);
            expect(trail()).toEqual(['MKCOL /photos/', 'PUT /photos/b.jpg']);
        });

        /**
         * Not aborted: the request is tiny, and a server that has already started it would
         * carry on creating the folder anyway. Aborting only to send it again on the next
         * drop is what brought the race back (a second MKCOL overlapping the first on the
         * server, which mod_dav answers 403).
         */
        it('lets a MKCOL finish when every file waiting on it is cancelled, and remembers it', async () => {
            const server = holdMkcols();
            const uploads = [
                connector.upload(scope, uploading('photos/a.jpg', new File(['x'], 'a.jpg'))).subscribe(),
                connector.upload(scope, uploading('photos/b.jpg', new File(['x'], 'b.jpg'))).subscribe(),
            ];
            await settle();
            uploads.forEach(upload => upload.unsubscribe());
            const signal = (vi.mocked(clients.send).mock.calls[0][2] as RequestInit).signal;
            expect(signal?.aborted ?? false, 'MKCOL left running').toBe(false);

            const late = start('photos/c.jpg');
            await settle();
            expect(mkcols(), 'the new file joins the request in flight').toEqual(['MKCOL /photos/']);
            await server.answer('/photos/');

            expect(late.done).toBe(true);
            const next = start('photos/d.jpg');
            await settle();
            expect(next.done).toBe(true);
            expect(mkcols()).toEqual(['MKCOL /photos/']);
        });

        /**
         * The hazard of a shared request: a file that starts synchronously while the failure
         * is being delivered must not rejoin the dead request, or find it in the map while a
         * second request is in flight and so let a third file race it.
         */
        it('sends one new MKCOL for files that start while a failure is delivered', async () => {
            const server = holdMkcols();
            const followers: {
                done: boolean;
                error: unknown;
            }[] = [];
            connector.upload(scope, uploading('photos/a.jpg', new File(['x'], 'a.jpg'))).subscribe({
                error: () => followers.push(start('photos/b.jpg'), start('photos/c.jpg')),
            });
            await settle();
            await server.answer('/photos/', 500);
            await settle();
            expect(mkcols()).toEqual(['MKCOL /photos/', 'MKCOL /photos/']);
            const later = start('photos/d.jpg');
            await settle();
            expect(mkcols(), 'a later file joins the second request').toEqual(['MKCOL /photos/', 'MKCOL /photos/']);

            await server.answer('/photos/');
            expect([...followers, later].map(f => f.done)).toEqual([true, true, true]);
        });

        it('lets every file through on a shared 405, and remembers the folder', async () => {
            statSays('directory');
            const server = holdMkcols();
            const files = [start('photos/a.jpg'), start('photos/b.jpg')];
            await settle();
            await server.answer('/photos/', 405);

            expect(files.every(f => f.done && !f.error)).toBe(true);
            start('photos/c.jpg');
            await settle();
            expect(mkcols()).toEqual(['MKCOL /photos/']);
        });

        it('shares folders between files at different depths', async () => {
            const server = holdMkcols();
            const files = [start('photos/a.jpg'), start('photos/sub/b.jpg'), start('photos/sub/c.jpg')];
            await settle();
            await server.answer('/photos/');
            await server.answer('/photos/sub/');

            expect(files.every(f => f.done)).toBe(true);
            expect(mkcols()).toEqual(['MKCOL /photos/', 'MKCOL /photos/sub/']);
        });

        it('shares a folder between a copy and an upload into it', async () => {
            const server = holdMkcols();
            let copied = false;
            connector.copy(scope, { bucket: '/', key: 'a.txt', size: 1, lastModified: '' }, '/', 'photos/a.txt', false).subscribe({ complete: () => copied = true });
            const uploaded = start('photos/b.jpg');
            await settle();
            await server.answer('/photos/');

            expect(copied).toBe(true);
            expect(uploaded.done).toBe(true);
            expect(mkcols()).toEqual(['MKCOL /photos/']);
        });

        // The executor runs as many as this answers (its own spec: "several files at once").
        it('runs three files at once, and a large one alone', () => {
            const sized = (size: number) => uploading('a.bin', { name: 'a.bin', size } as File);
            const concurrency = (size: number) => connector.uploadConcurrency(scope, sized(size));

            expect(concurrency(10)).toBe(3);
            expect(concurrency(WEBDAV_LARGE_FILE_BYTES)).toBe(3);
            expect(concurrency(WEBDAV_LARGE_FILE_BYTES + 1)).toBe(1);
        });
    });

    describe('when a folder it made is not there any more', () => {
        const conflict = () => failsWith(409);
        /** Uploads into `photos/`, so the connector remembers that folder. */
        const rememberPhotos = async () => {
            answers(201);
            await lastValueFrom(connector.upload(scope, uploading('photos/a.jpg', new File(['x'], 'a.jpg'))));
            clients.send.mockClear();
        };

        it('forgets the folders under one it deleted', async () => {
            answers(201);
            await lastValueFrom(connector.upload(scope, uploading('photos/sub/a.jpg', new File(['x'], 'a.jpg'))));
            await firstValueFrom(connector.deletePrefix(scope, 'photos/'));
            clients.send.mockClear();

            await lastValueFrom(connector.upload(scope, uploading('photos/sub/b.jpg', new File(['x'], 'b.jpg'))));

            expect(trail()).toEqual(['MKCOL /photos/', 'MKCOL /photos/sub/', 'PUT /photos/sub/b.jpg']);
        });

        // Deleted by someone else, or in another tab: the 409 is the first the app hears of it.
        it('makes the folder again and retries once when an upload into a remembered one gets 409', async () => {
            await rememberPhotos();
            let puts = 0;
            clients.send.mockImplementation((_id, _path, init) => (init as RequestInit).method === 'PUT' && puts++ === 0 ? conflict() : created());

            await expect(lastValueFrom(connector.upload(scope, uploading('photos/b.jpg', new File(['x'], 'b.jpg'))))).resolves.not.toThrow();

            expect(trail()).toEqual(['PUT /photos/b.jpg', 'MKCOL /photos/', 'PUT /photos/b.jpg']);
        });

        it('retries a copy into a remembered folder the same way', async () => {
            await rememberPhotos();
            let copies = 0;
            clients.send.mockImplementation((_id, _path, init) => (init as RequestInit).method === 'COPY' && copies++ === 0 ? conflict() : created());

            await expect(lastValueFrom(connector.copy(scope, { bucket: '/', key: 'b.txt', size: 1, lastModified: '' }, '/', 'photos/b.txt', false))).resolves.not.toThrow();

            expect(trail()).toEqual(['COPY /b.txt', 'MKCOL /photos/', 'COPY /b.txt']);
        });

        // The folders were just made, so a second try could only fail the same way, and
        // would re-send the whole file to find out.
        it('does not retry a 409 when it has just made the folders', async () => {
            clients.send.mockImplementation((_id, _path, init) => (init as RequestInit).method === 'PUT' ? conflict() : created());

            await expect(lastValueFrom(connector.upload(scope, uploading('photos/b.jpg', new File(['x'], 'b.jpg'))))).rejects.toThrow();

            expect(trail()).toEqual(['MKCOL /photos/', 'PUT /photos/b.jpg']);
        });

        // The files in flight all get their 409; the first one's MKCOL makes the folder, and
        // the rest find it there (405) and must still retry.
        it('retries when another write has made the folder again meanwhile', async () => {
            await rememberPhotos();
            statSays('directory');
            let puts = 0;
            clients.send.mockImplementation((_id, _path, init) => {
                const method = (init as RequestInit).method;
                return method === 'PUT' && puts++ === 0 ? conflict()
                    : method === 'MKCOL' ? failsWith(405) : created();
            });

            await expect(lastValueFrom(connector.upload(scope, uploading('photos/b.jpg', new File(['x'], 'b.jpg'))))).resolves.not.toThrow();

            expect(trail()).toEqual(['PUT /photos/b.jpg', 'MKCOL /photos/', 'PUT /photos/b.jpg']);
        });

        // A file where the folder should be: MKCOL answers 405 there too, but the stat finds
        // a file, and sending the whole file again could only fail the same way.
        it('does not retry when a file sits where the folder should be', async () => {
            await rememberPhotos();
            statSays('file');
            clients.send.mockImplementation((_id, _path, init) => {
                const method = (init as RequestInit).method;
                return method === 'PUT' ? conflict() : method === 'MKCOL' ? failsWith(405) : created();
            });

            await expect(lastValueFrom(connector.upload(scope, uploading('photos/b.jpg', new File(['x'], 'b.jpg'))))).rejects.toThrow();

            expect(trail()).toEqual(['PUT /photos/b.jpg', 'MKCOL /photos/']);
        });

        it('retries only once', async () => {
            await rememberPhotos();
            clients.send.mockImplementation((_id, _path, init) => (init as RequestInit).method === 'PUT' ? conflict() : created());

            await expect(lastValueFrom(connector.upload(scope, uploading('photos/b.jpg', new File(['x'], 'b.jpg'))))).rejects.toThrow();

            expect(trail()).toEqual(['PUT /photos/b.jpg', 'MKCOL /photos/', 'PUT /photos/b.jpg']);
        });
    });

    /**
     * 405 is not the only answer a server gives for a folder that is already there: mod_dav
     * answers a MKCOL that lost a race with 403. So a refusal is checked against the server
     * before it fails anyone, which also covers a race with another tab or client.
     */
    describe('a MKCOL refused for a folder that exists', () => {
        beforeEach(() => { clients.send.mockImplementation((_id, _path, init) => (init as RequestInit).method === 'MKCOL'
            ? failsWith(403)
            : Promise.resolve(new Response(null, { status: 201 }))); });

        it('carries on when the server says the folder is there', async () => {
            statSays('directory');

            await expect(lastValueFrom(connector.upload(scope, uploading('photos/a.jpg', new File(['x'], 'a.jpg'))))).resolves.not.toThrow();

            expect(trail()).toEqual(['MKCOL /photos/', 'PUT /photos/a.jpg']);
            expect(clients.forConnection).toHaveBeenCalledTimes(1);
        });

        it('fails with the MKCOL\'s own error when a file is there instead', async () => {
            statSays('file');

            await expect(lastValueFrom(connector.upload(scope, uploading('photos/a.jpg', new File(['x'], 'a.jpg'))))).rejects.toEqual(expect.objectContaining({ status: 403 }));
            expect(trail()).toEqual(['MKCOL /photos/']);
        });

        it('leaves a 405 for a file to the write, and does not remember it as a folder', async () => {
            statSays('file');
            clients.send.mockImplementation((_id, _path, init) => (init as RequestInit).method === 'MKCOL' ? failsWith(405) : created());

            await lastValueFrom(connector.upload(scope, uploading('photos/a.jpg', new File(['x'], 'a.jpg'))));
            await lastValueFrom(connector.upload(scope, uploading('photos/b.jpg', new File(['x'], 'b.jpg'))));

            expect(trail()).toEqual(['MKCOL /photos/', 'PUT /photos/a.jpg', 'MKCOL /photos/', 'PUT /photos/b.jpg']);
        });

        it('fails with the MKCOL\'s own error when the check fails too', async () => {
            statSays(Object.assign(new Error('404'), { status: 404 }));

            await expect(lastValueFrom(connector.upload(scope, uploading('photos/a.jpg', new File(['x'], 'a.jpg'))))).rejects.toEqual(expect.objectContaining({ status: 403 }));
        });
    });

    it('forgets which collections exist once the panel closes', async () => {
        answers(201);
        await lastValueFrom(connector.upload(scope, uploading('photos/a.jpg', new File(['x'], 'a.jpg'))));
        connector.releaseAll();
        clients.send.mockClear();

        await lastValueFrom(connector.upload(scope, uploading('photos/b.jpg', new File(['x'], 'b.jpg'))));

        expect(trail()).toEqual(['MKCOL /photos/', 'PUT /photos/b.jpg']);
    });

    /**
     * `docs` + `plans` concatenates to `docsplans/` — a sibling with a mashed-together
     * name, created silently. The sole caller always hands back a trailing-slashed prefix
     * today, so this is the asymmetry `deletePrefix` already did not have rather than a
     * live defect.
     */
    it('creates inside the parent whichever way it is spelled', async () => {
        answers(201);

        await firstValueFrom(connector.createFolder(scope, 'docs', 'plans'));

        expect(trail()).toEqual(['MKCOL /docs/plans/']);
    });

    const file = (key: string, size = 10): S3Object => ({ bucket: '/', key, size, lastModified: '' });

    const headerOf = (name: string) => (sent().init.headers as Record<string, string>)[name];

    /**
     * The good branch, and the reason a WebDAV move is cheap where an S3 one is not: MOVE
     * is a rename the server does in place, with no bytes crossing the wire at all.
     */
    it('moves a file with one MOVE, server-side', async () => {
        answers(201);

        const result = await firstValueFrom(connector.copy(scope, file('docs/a.txt'), '/', 'docs/b.txt', true, scope));

        expect(sent().init.method).toBe('MOVE');
        expect(sent().path).toBe('/docs/a.txt');
        expect(result.moved).toBe(true);
        expect(result.destinationObject.key).toBe('docs/b.txt');
    });

    it('copies with COPY, and leaves the source where it is', async () => {
        answers(201);

        const result = await firstValueFrom(connector.copy(scope, file('docs/a.txt'), '/', 'docs/b.txt', false, scope));

        expect(sent().init.method).toBe('COPY');
        expect(result.moved).toBe(false);
    });

    /**
     * § 10.3 makes Destination an absolute URI. A path — the spelling every other header
     * in this connector uses — is what a server answers 400 to, and it would have passed
     * an assertion that only checked the key was in there somewhere.
     */
    it('addresses the destination absolutely, as the specification requires', async () => {
        answers(201);

        await firstValueFrom(connector.copy(scope, file('a.txt'), '/', 'docs/b.txt', false, scope));

        expect(headerOf('Destination')).toBe('https://dav.example.com/share/docs/b.txt');
        // S3's PutObject and CopyObject both replace silently, and the destination key was
        // already settled upstream; 'F' would fail a copy the same action on S3 completes.
        expect(headerOf('Overwrite')).toBe('T');
    });

    // § 9.8.5 makes this a 403, and there is nothing to do either way.
    it('skips a copy whose two ends are the same file, without asking the server', async () => {
        const result = await firstValueFrom(connector.copy(scope, file('docs/a.txt'), '/', 'docs/a.txt', false, scope));

        expect(result.skipped).toBe(true);
        expect(clients.send).not.toHaveBeenCalled();
    });

    it('builds the folders the destination needs before moving into them', async () => {
        answers(201);

        await firstValueFrom(connector.copy(scope, file('a.txt'), '/', 'archive/2026/a.txt', false, scope));

        expect(trail()).toEqual(['MKCOL /archive/', 'MKCOL /archive/2026/', 'COPY /a.txt']);
    });

    /**
     * Two connections cannot COPY to each other even against one server: Destination is
     * reached with the credential of the request carrying it, and the second connection's
     * is a different one. So the bytes come through the browser.
     */
    it('relays between two connections rather than asking one to reach the other', async () => {
        const other: ConnectionScope = { ...scope, connectionId: 'c2' };
        clients.fetchBytes.mockResolvedValue(new Response('the bytes'));
        answers(201);

        const result = await firstValueFrom(connector.copy(scope, file('a.txt'), '/', 'b.txt', false, other));

        expect(clients.fetchBytes).toHaveBeenCalledWith('c1', '/a.txt');
        expect(vi.mocked(clients.send).mock.lastCall[0]).toBe('c2');
        expect(sent().init.method).toBe('PUT');
        expect(await (sent().init.body as Blob).text()).toBe('the bytes');
        expect(result.moved).toBe(false);
    });

    it('reports the bytes it actually carried across', async () => {
        const other: ConnectionScope = { ...scope, connectionId: 'c2' };
        clients.fetchBytes.mockResolvedValue(new Response('the bytes'));
        answers(201);
        const readings: number[] = [];

        await firstValueFrom(connector.copy(
        // A size the listing got wrong, so the reading cannot come from the row.
        scope, file('a.txt', 999), '/', 'b.txt', false, other, loaded => readings.push(loaded)));

        expect(readings).toEqual(['the bytes'.length]);
    });

    it('saves text with a PUT at the file, typed from the extension', async () => {
        answers(201);

        const row = await firstValueFrom(connector.writeFile(scope, 'docs/a.md', new Blob(['# hi']), 'md'));

        expect(sent().init.method).toBe('PUT');
        expect(sent().path).toBe('/docs/a.md');
        // Left to the server to guess, a save comes back as an attachment afterwards.
        expect((sent().init.body as Blob).type).toBe('text/markdown');
        expect(await (sent().init.body as Blob).text()).toBe('# hi');
        expect(row.key).toBe('docs/a.md');
        expect(row.size).toBe(4);
    });

    it('saves only over the revision it read, and reports the one it made', async () => {
        clients.send.mockResolvedValue(new Response(null, { status: 201, headers: { ETag: '"v2"' } }));

        const row = await firstValueFrom(connector.writeFile(scope, 'a.txt', new Blob(['x']), 'txt', '"v1"'));

        expect(new Headers(sent().init.headers).get('If-Match')).toBe('"v1"');
        expect(row.etag).toBe('"v2"');
    });

    it('sends no condition when it has no revision', async () => {
        answers(201);

        await firstValueFrom(connector.writeFile(scope, 'a.txt', new Blob(['x']), 'txt'));

        expect(new Headers(sent().init.headers).has('If-Match')).toBe(false);
    });

    it('reports a 412 as a conflict, so the editor can offer Reload or Overwrite', async () => {
        clients.send.mockRejectedValue(Object.assign(new Error('412 Precondition Failed'), { status: 412 }));

        await expect(firstValueFrom(connector.writeFile(scope, 'a.txt', new Blob(['x']), 'txt', '"v1"'))).rejects.toEqual(expect.any(WriteConflict));
    });

    /**
     * Identity, not content: the picked File goes to fetch as the body so the browser
     * streams it, and no byte of the user's file passes through JavaScript. A version that
     * read it into an ArrayBuffer first would satisfy every other assertion here.
     */
    it('uploads the picked File itself, at the key the caller built', async () => {
        answers(201);
        const file = uploading('docs/report.pdf', new File(['pdf bytes'], 'report.pdf'));

        const readings: number[] = [];
        const events = await lastValueFrom(connector.upload(scope, file, loaded => readings.push(loaded)).pipe(toArray()));

        expect(sent().init.method).toBe('PUT');
        expect(sent().path).toBe('/docs/report.pdf');
        expect(sent().init.body).toBe(file.fileHandle.file);
        expect(readings, 'one reading, as the PUT starts').toEqual([0]);
        expect(events.map(e => e.status)).toEqual(['completed']);
        expect(events[0].loaded).toBe(file.fileHandle.file.size);
    });

    /**
     * The Stop button, which unsubscribes rather than calling anything. Wired to a flag
     * instead of to teardown, the request would run to completion and write the file the
     * user just cancelled.
     */
    it('aborts the request in flight when its subscriber goes away', () => {
        let signal: AbortSignal | undefined;
        clients.send.mockImplementation((_id, _path, init) => {
            signal = init.signal;
            return new Promise(() => { });
        });

        const subscription = connector.upload(scope, uploading('a.bin', new File(['x'], 'a.bin'))).subscribe();
        expect(signal!.aborted, 'not before the subscriber leaves').toBe(false);
        subscription.unsubscribe();

        expect(signal!.aborted).toBe(true);
    });

    it('fails the row when the server refuses the write', async () => {
        clients.send.mockRejectedValue(new Error('403 Forbidden'));

        await expect(lastValueFrom(connector.upload(scope, uploading('a.bin', new File(['x'], 'a.bin'))))).rejects.toThrowError(/403/);
    });

    // RFC 4918 § 9.6.1: a member that succeeded need not be listed, so a 207 naming only
    // failures is normal — but one that lists successes must not read as total failure.
    it('accepts a 207 whose members all succeeded', async () => {
        answers(207, `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">
 <d:response><d:href>/dav/docs/a.txt</d:href><d:status>HTTP/1.1 204 No Content</d:status></d:response>
</d:multistatus>`);

        await expect(firstValueFrom(connector.deletePrefix(scope, 'docs/'))).resolves.not.toThrow();
    });

    it('renames a file with one MOVE that refuses to overwrite', async () => {
        answers(201);

        await firstValueFrom(connector.rename(scope, 'docs/a.txt', 'b.txt'));

        expect(sent().init.method).toBe('MOVE');
        expect(sent().path).toBe('/docs/a.txt');
        expect(headerOf('Destination')).toBe('https://dav.example.com/share/docs/b.txt');
        expect(headerOf('Overwrite')).toBe('F');
    });

    it('keeps the trailing slash on both ends of a folder rename', async () => {
        answers(201);

        await firstValueFrom(connector.rename(scope, 'docs/old/', 'new'));

        expect(sent().path).toBe('/docs/old/');
        expect(headerOf('Destination')).toBe('https://dav.example.com/share/docs/new/');
    });

    it('reads a 412 as a name that is already taken', async () => {
        clients.send.mockRejectedValue(Object.assign(new Error('412 Precondition Failed'), { status: 412 }));

        const rejected = firstValueFrom(connector.rename(scope, 'a.txt', 'b.txt'));
        await expect(rejected).rejects.toBeInstanceOf(NameTakenError);
        await expect(rejected).rejects.toHaveProperty('message', 'A file or folder named b.txt already exists here');
    });

    it('passes any other refusal through as the server gave it', async () => {
        const refused = Object.assign(new Error('403 Forbidden'), { status: 403 });
        clients.send.mockRejectedValue(refused);

        await expect(firstValueFrom(connector.rename(scope, 'a.txt', 'A.txt'))).rejects.toEqual(refused);
    });

    it('forgets the collections it knew under a renamed folder', async () => {
        answers(201);
        await lastValueFrom(connector.upload(scope, uploading('old/sub/a.jpg', new File(['x'], 'a.jpg'))));
        await firstValueFrom(connector.rename(scope, 'old/', 'new'));
        clients.send.mockClear();

        await lastValueFrom(connector.upload(scope, uploading('old/sub/b.jpg', new File(['x'], 'b.jpg'))));

        expect(trail()).toEqual(['MKCOL /old/', 'MKCOL /old/sub/', 'PUT /old/sub/b.jpg']);
    });

    // A 207 means some members moved, so the memo can no longer vouch for the old path.
    it('fails a folder rename the server only partly did, and still forgets the old folder', async () => {
        answers(201);
        await lastValueFrom(connector.upload(scope, uploading('old/sub/a.jpg', new File(['x'], 'a.jpg'))));
        answers(207, partialDelete('/share/old/sub/a.jpg'));

        await expect(firstValueFrom(connector.rename(scope, 'old/', 'new'))).rejects.toThrowError(/did not rename that folder completely/);

        answers(201);
        clients.send.mockClear();
        await lastValueFrom(connector.upload(scope, uploading('old/sub/b.jpg', new File(['x'], 'b.jpg'))));

        expect(trail()).toEqual(['MKCOL /old/', 'MKCOL /old/sub/', 'PUT /old/sub/b.jpg']);
    });
});

/**
 * A folder copy is hundreds of requests in a row, and a bucket search is one PROPFIND and
 * one XML parse per collection. Inside the Angular zone every turn of each request's wire
 * — the fetch settling, the headers landing, the body being read — is a whole-application
 * change detection pass: with the explorer open that is a walk of every pane and every
 * row, and the S3 side measured 23 passes per object, 6924 for a copy of 300, with the tab
 * not answering.
 *
 * So the property under test is not "some boundary exists" but the one that matters: the
 * number of passes must not grow with how many turns a request takes.
 */
describe('WebDavConnector moves objects outside the Angular zone', () => {
    let clients: MockedObject<WebDavClientService>;
    let connector: WebDavConnector;
    let zone: NgZone;

    const scope: ConnectionScope = { connectionId: 'c1', rootId: '/', connector: 'webdav' };
    const other: ConnectionScope = { ...scope, connectionId: 'c2' };
    const object = { bucket: '/', key: 'a.txt', size: 9, lastModified: '' };

    beforeEach(() => {
        clients = spyObj<WebDavClientService>('WebDavClientService', [
            'forConnection', 'forCredentials', 'connection', 'originsFor', 'send', 'fetchBytes', 'urlFor'
        ]);
        clients.urlFor.mockImplementation(async (_id, path) => `https://dav.example.com/share${path}`);
        TestBed.configureTestingModule({
            providers: [WebDavConnector, { provide: WebDavClientService, useValue: clients }],
        });
        connector = TestBed.inject(WebDavConnector);
        zone = TestBed.inject(NgZone);
    });

    /**
     * Every request crosses `turns` turns of the event loop before it answers, the way a
     * real one does rather than resolving in a single microtask.
     *
     * It also forgets which collections exist. Without that the two runs of a measurement
     * do DIFFERENT work — the first builds `docs/` and the second finds it in the memo and
     * skips the MKCOL — and the comparison is then between two different request counts
     * rather than between two wire speeds. Caught by this test reporting 3 against 4.
     */
    function answeringOver(turns: number): void {
        connector.releaseAll();
        const cross = async () => {
            for (let i = 0; i < turns; i++) {
                await new Promise(resolve => setTimeout(resolve));
            }
        };
        clients.send.mockImplementation(async () => {
            await cross();
            return new Response(null, { status: 201 });
        });
        clients.fetchBytes.mockImplementation(async () => {
            await cross();
            return new Response('the bytes');
        });
        clients.forConnection.mockImplementation(async () => {
            await cross();
            return { getDirectoryContents: async () => { await cross(); return []; } } as any;
        });
    }

    async function expectPassesIndependentOfTheWire(work: () => Promise<unknown>): Promise<void> {
        answeringOver(1);
        const few = await ticksDuring(zone, work);
        answeringOver(8);
        const many = await ticksDuring(zone, work);

        expect(many).toBe(few);
    }

    it('copies within one connection without a pass per request', () => expectPassesIndependentOfTheWire(() => firstValueFrom(connector.copy(scope, object, '/', 'b.txt', false, scope))));

    it('relays between two connections without a pass per request', () => expectPassesIndependentOfTheWire(() => firstValueFrom(connector.copy(scope, object, '/', 'b.txt', false, other))));

    it('uploads without a pass per request', () => expectPassesIndependentOfTheWire(() => lastValueFrom(connector.upload(scope, {
        batchId: 'b1', storageDescriptor: scope, key: 'docs/a.txt', parentId: '',
        fileHandle: new FileHandle('a.txt', new File(['x'], 'a.txt')),
    }))));

    it('deletes without a pass per request', () => expectPassesIndependentOfTheWire(() => firstValueFrom(connector.delete(scope, 'a.txt'))));

    it('walks a tree without a pass per request', () => expectPassesIndependentOfTheWire(() => lastValueFrom(connector.listPaged(scope, '').pipe(toArray()))));

    // The upload and copy queues subscribe from outside the zone: an outcome brought in for them
    // would be a whole-page pass per object of a folder.
    const fromQueues: [
        string,
        () => Observable<unknown>
    ][] = [
        ['an upload', () => connector.upload(scope, {
                batchId: 'b1', storageDescriptor: scope, key: 'a.txt', parentId: '',
                fileHandle: new FileHandle('a.txt', new File(['x'], 'a.txt')),
            })],
        ['a copy', () => connector.copy(scope, object, '/', 'b.txt', false, scope)],
    ];
    for (const [what, operation] of fromQueues) {
        it(`hands ${what}'s outcome to a caller outside the zone without entering it`, async () => {
            answeringOver(1);
            let delivered: boolean | null = null;

            const passes = await ticksFromOutside(zone, () => lastValueFrom(operation()
                .pipe(tap(() => delivered = NgZone.isInAngularZone()))));

            expect(delivered).toBe(false);
            expect(passes).toBe(0);
        });
    }

    /** The other half of the contract: work happens outside, results arrive inside, so
     *  nothing downstream has to know where it ran. */
    it('still delivers its result inside the zone', async () => {
        answeringOver(1);
        let delivered: boolean | null = null;

        await zone.run(() => firstValueFrom(connector.copy(scope, object, '/', 'b.txt', false, scope)
            .pipe(tap(() => delivered = NgZone.isInAngularZone()))));

        expect(delivered).toBe(true);
    });
});
