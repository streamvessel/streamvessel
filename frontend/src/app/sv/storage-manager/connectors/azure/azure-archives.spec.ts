import { TestBed } from '@angular/core/testing';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideHttpClient } from '@angular/common/http';
import { firstValueFrom, of } from 'rxjs';
import { Connector } from '../connector';
import { AzureConnector } from './azure.connector';
import { AzureBlobClientService, AzureRequest } from './azure-blob-client.service';
import { AzureBlobError } from './azure-errors';
import { S3LocalService } from '../s3/extension/s3-local.service';
import { S3LocalConnectionService } from '../s3/extension/s3-local-connection.service';
import { MixedConnectionCopyService } from '../s3/mixed-connection-copy.service';
import { PackagedOriginAccessService } from '../../../../service/packaged-origin-access.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { FileUploadService } from '../s3/file-upload.service';
import { CrossConnectionCopyService } from '../s3/backend/cross-connection-copy.service';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { HostAccessService } from '../../service/host-access.service';
import { S3BackendService } from '../s3/backend/s3-backend.service';
import { ConnectionTypeResolver } from '../../service/connection-type-resolver';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { gzip, makeTar, makeZip, zstdStored } from '../../common/archive/testing/archive-fixtures';
import { asBlobPart } from '../../common/read-to-blob';
import { UploadingFile } from '../../service/dto/uploading-file';
import { spyObj } from '../../../../../testing/spy-obj';

const SIGNED = 'https://acct.blob.example.test/logs/signed';

/** One blob as Azure serves it. A suffix range is not one Azure knows, so the whole blob comes back. */
class FakeBlob {
    bytes: Uint8Array = new Uint8Array(0);
    etag = '"1"';
    reads: string[] = [];

    set(bytes: Uint8Array): void {
        this.bytes = bytes;
        this.etag = `"${Number(this.etag.slice(1, -1)) + 1}"`;
    }

    answer(method: string, range?: string, ifMatch?: string): Response {
        this.reads.push(method === 'HEAD' ? 'HEAD' : range ?? 'whole');
        if (ifMatch && ifMatch !== this.etag) { return new Response(null, { status: 412 }); }
        const headers = { ETag: this.etag, 'Content-Length': String(this.bytes.length) };
        if (method === 'HEAD') { return new Response(null, { headers }); }
        const span = /^bytes=(\d+)-(\d+)$/.exec(range ?? '');
        if (!span) { return new Response(asBlobPart(this.bytes) as BodyInit, { headers }); }
        const start = Number(span[1]);
        if (start >= this.bytes.length) { return new Response(null, { status: 416 }); }
        const part = this.bytes.slice(start, Number(span[2]) + 1);
        return new Response(asBlobPart(part) as BodyInit, { status: 206, headers: {
            ETag: this.etag, 'Content-Length': String(part.length),
            'Content-Range': `bytes ${start}-${start + part.length - 1}/${this.bytes.length}`,
        } });
    }
}

function row(id: string, isFolder = false): ExplorerItem {
    const name = id.replace(/\/$/, '').split('/').pop()!;
    return { id, parentId: '', name, displayPath: id, isFolder, extension: '' };
}

// The device connector asks Azure itself; the account one reads links the server made.
for (const place of ['device', 'account'] as const) {
    describe(`Azure archives, connection kept on the ${place}`, () => {
        const scope: ConnectionScope = {
            connectionId: place, rootId: 'logs', rootPrefix: 'team/', connector: 'azure',
            ...(place === 'account' ? { accountConnection: true } : {}),
        };
        let blob: FakeBlob;
        let connector: Connector;
        let sent: string[];
        /** Runs once the archive's size was told, before its end is read. */
        let onSized: () => void;
        const read = async (id: string) =>
            new TextDecoder().decode((await firstValueFrom(connector.readFile(scope, id))).bytes);
        const list = async (id: string) =>
            (await firstValueFrom(connector.listItems(scope, id))).rows.map(r => [r.id, r.isFolder, r.permission]);

        beforeEach(() => {
            blob = new FakeBlob();
            sent = [];
            onSized = () => undefined;
            const client = spyObj<AzureBlobClientService>('AzureBlobClientService', ['send', 'connection', 'credentials']);
            client.send.mockImplementation(async (_id: string, request: AzureRequest) => {
                sent.push(`${request.method} ${request.blob}`);
                const answer = blob.answer(request.method, request.headers?.['x-ms-range'], request.headers?.['if-match']);
                if (request.method === 'HEAD') { onSized(); }
                if (answer.status >= 300) { throw new AzureBlobError(answer.status, undefined, 'refused'); }
                return answer;
            });
            const types = spyObj<ConnectionTypeResolver>('ConnectionTypeResolver', ['typeOf']);
            types.typeOf.mockReturnValue(of(place === 'device' ? ConnectionTypeEnum.local : ConnectionTypeEnum.cloud));
            TestBed.configureTestingModule({
                providers: [
                    provideHttpClient(), provideHttpClientTesting(),
                    { provide: AzureBlobClientService, useValue: client },
                    { provide: ConnectionTypeResolver, useValue: types },
                    // What the packaged apps' runtime and the upload queues would bring; no archive read uses them.
                    { provide: PackagedOriginAccessService, useValue: { ensureForTransferUrl: () => of(true) } },
                    { provide: S3LocalConnectionService, useValue: {} },
                    { provide: MixedConnectionCopyService, useValue: {} },
                    { provide: S3LocalService, useValue: {} },
                    { provide: AnalyticsService, useValue: {} },
                    { provide: DynamicS3ConnectionService, useValue: {} },
                    { provide: FileUploadService, useValue: {} },
                    { provide: CrossConnectionCopyService, useValue: {} },
                    { provide: HostAccessService, useValue: {} },
                ],
            });
            connector = TestBed.inject(AzureConnector);
            if (place === 'account') {
                const backend = TestBed.inject(S3BackendService);
                vi.spyOn(backend, 'getInternalPresignedLink').mockReturnValue(of({ presignedLink: SIGNED }));
                vi.spyOn(backend, 'describeObject').mockImplementation((_scope, key) => {
                    sent.push(`describe ${key}`);
                    const size = blob.bytes.length;
                    onSized();
                    return of({ bucket: 'logs', key, size, lastModified: '' });
                });
                vi.spyOn(window, 'fetch').mockImplementation(async (_url, init) => {
                    const headers = new Headers(init?.headers);
                    return blob.answer('GET', headers.get('Range') ?? undefined, headers.get('If-Match') ?? undefined);
                });
            }
        });

        afterEach(() => TestBed.inject(HttpTestingController).verify());

        const zip = (top = 'top') => makeZip([
            { name: 'docs/readme.txt', content: 'hello from the zip', deflate: true },
            { name: 'top.txt', content: top },
        ]);
        const tar = makeTar([{ name: 'a/one.txt', content: 'one' }, { name: 'two.txt', content: 'two' }]);

        it('opens every archive format as a folder, and nothing else', () => {
            for (const name of ['a.zip', 'a.jar', 'a.war', 'a.ear', 'a.aar', 'a.apk', 'a.whl', 'a.nupkg', 'a.vsix', 'a.xpi',
                                'a.tar', 'a.tar.gz', 'a.tgz', 'a.tar.zst', 'a.tzst']) {
                expect(connector.openAsFolder(row(`team/${name}`)), name).toBe(`team/${name}!/`);
            }
            for (const item of [row('team/a.txt'), row('team/a.log.gz'), row('team/a.zip/', true), row('team/a.zip!/b.zip')]) {
                expect(connector.openAsFolder(item), item.id).toBeUndefined();
            }
        });

        it('lists and reads a zip without one suffix range', async () => {
            blob.set(await zip());
            expect(await list('team/a.zip!/')).toEqual([
                ['team/a.zip!/docs/', true, 'READ'], ['team/a.zip!/top.txt', false, 'READ'],
            ]);
            expect((await firstValueFrom(connector.listItemsPage(scope, 'team/a.zip!/docs/'))).rows.map(r => r.name))
                .toEqual(['readme.txt']);
            expect(await read('team/a.zip!/docs/readme.txt')).toBe('hello from the zip');
            expect(blob.reads.every(r => r === 'HEAD' || /^bytes=\d+-\d+$/.test(r))).toBe(true);
        });

        it('lists and reads a tar, compressed or not', async () => {
            for (const [name, bytes] of [['b.tar', tar], ['b.tar.gz', await gzip(tar)], ['b.tar.zst', zstdStored(tar)],
                                         // Stored with Content-Encoding: gzip, the browser hands back the tar itself.
                                         ['decoded.tar.gz', tar]] as const) {
                blob.set(bytes);
                expect((await list(`team/${name}!/`)).map(([id]) => id), name)
                    .toEqual([`team/${name}!/a/`, `team/${name}!/two.txt`]);
                expect(await read(`team/${name}!/a/one.txt`), name).toBe('one');
            }
        });

        it('reads an entry of a replaced archive from the new one, never from old offsets', async () => {
            blob.set(await zip());
            await list('team/a.zip!/');
            blob.set(await makeZip([{ name: 'first.txt', content: 'x'.repeat(500) }, { name: 'top.txt', content: 'NEW' }]));
            expect(await read('team/a.zip!/top.txt')).toBe('NEW');

            const replaced = makeTar([{ name: 'other.txt', content: 'z' }, { name: 'two.txt', content: 'TWO' }]);
            blob.set(tar);
            await list('team/a.tar!/');
            blob.set(replaced);
            expect(await read('team/a.tar!/two.txt')).toBe('TWO');
            await expect(read('team/a.tar!/a/one.txt')).rejects.toThrowError(/not in the archive any more/);
        });

        it('opens an archive that shrank between its size and its end', async () => {
            const small = await zip();
            blob.set(await makeZip([{ name: 'big.txt', content: 'x'.repeat(200_000) }]));
            onSized = () => {
                onSized = () => undefined;
                blob.set(small);
            };
            expect((await list('team/a.zip!/')).map(([id]) => id)).toEqual(['team/a.zip!/docs/', 'team/a.zip!/top.txt']);
        });

        it('gives up on an archive that changes at every read', async () => {
            blob.set(await zip());
            await list('team/a.zip!/');
            const answer = blob.answer.bind(blob);
            blob.answer = (method, range, ifMatch) => {
                blob.etag = `"${Number(blob.etag.slice(1, -1)) + 1}"`;
                return answer(method, range, ifMatch);
            };
            await expect(read('team/a.zip!/top.txt')).rejects.toThrowError(/changed while it was being read/);
        });

        it('says an empty file is no archive', async () => {
            await expect(list('team/empty.zip!/')).rejects.toMatchObject({ name: 'ArchiveError' });
        });

        it('serves the other reads of an entry out of the archive', async () => {
            blob.set(await zip());
            const id = 'team/a.zip!/docs/readme.txt';
            expect(await (await firstValueFrom(connector.readHead(scope, id, 5))).text()).toBe('hello');
            expect(await new Response(await firstValueFrom(connector.downloadStream(scope, id))).text()).toBe('hello from the zip');
            const { presignedLink } = await firstValueFrom(connector.mediaUrl(scope, id));
            expect(await (await fetchObjectUrl(presignedLink)).text()).toBe('hello from the zip');
            expect((await firstValueFrom(connector.item(scope, id)))?.name).toBe('readme.txt');
            expect(await firstValueFrom(connector.item(scope, 'team/a.zip!/'))).toBeUndefined();
            expect((await firstValueFrom(connector.listPaged(scope, 'team/a.zip!/'))).files.map(f => f.key))
                .toEqual([id, 'team/a.zip!/top.txt']);
            for (const link of [connector.streamingUrl(scope, id), connector.tabUrl(scope, id), connector.saveUrl(scope, id)]) {
                expect(await firstValueFrom(link)).toBeUndefined();
            }
        });

        it('names the archive without its separator in the breadcrumb', async () => {
            const chain = await firstValueFrom(connector.ancestors(scope, 'team/a.zip!/docs/'));
            expect(chain.map(c => c.name)).toEqual(['team', 'a.zip', 'docs']);
        });

        it('refuses every change inside an archive before reaching Azure', async () => {
            const id = 'team/a.zip!/top.txt';
            const inside = { bucket: 'logs', key: id, size: 3, lastModified: '' };
            const outside = { ...inside, key: 'team/x.txt' };
            const other: ConnectionScope = { ...scope, connectionId: 'other' };
            const upload = { key: id, fileHandle: { file: new File(['x'], 'x') } } as UploadingFile;
            const changes = {
                createFolder: connector.createFolder(scope, 'team/a.zip!/', 'new/'),
                delete: connector.delete(scope, id),
                deletePrefix: connector.deletePrefix(scope, 'team/a.zip!/docs/'),
                copyIn: connector.copy(scope, outside, 'logs', id, false),
                copyOut: connector.copy(scope, inside, 'logs', 'team/y.txt', false),
                copyOutElsewhere: connector.copy(scope, inside, 'logs', 'team/y.txt', false, other),
                upload: connector.upload(scope, upload),
                writeFile: connector.writeFile(scope, id, new Blob(['x']), 'txt'),
                getProperties: connector.getProperties(scope, id),
                share: connector.share(scope, id, 60),
                shareBatch: connector.shareBatch(scope, ['team/x.txt', id], 60),
            };
            for (const [name, change] of Object.entries(changes)) {
                await expect(firstValueFrom<unknown>(change), name).rejects.toMatchObject({ name: 'ArchiveError' });
            }
            expect(sent).toEqual([]);
            expect(connector.itemCapabilities(row(id))).toEqual(expect.objectContaining({
                editText: false, rename: false, copy: false, move: false, delete: false, share: false, write: false,
            }));
            expect(connector.itemCapabilities(row('team/a.zip'))).toEqual({ restore: false });
        });
    });
}

/** The account's cases replace `fetch`, so an object URL is read with XMLHttpRequest. */
function fetchObjectUrl(url: string): Promise<Blob> {
    return new Promise((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open('GET', url);
        request.responseType = 'blob';
        request.onload = () => resolve(request.response);
        request.onerror = reject;
        request.send();
    });
}
