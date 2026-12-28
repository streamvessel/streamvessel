import { NgZone } from '@angular/core';
import { firstValueFrom, of } from 'rxjs';
import { ExplorerItem } from '../common/explorer-item';
import { readAll } from '../common/archive/byte-reader';
import { gzip, zstdStored } from '../common/archive/testing/archive-fixtures';
import { asBlobPart } from '../common/read-to-blob';
import { Connector } from './connector';
import { withLoneFileViews } from './lone-file-views';

const zone = new NgZone({ enableLongStackTrace: false });
const SD = { connectionId: 'c', rootId: 'share', connector: 'webdav' as const };
const text = '{"status":"info","message":"order placed"}\n'.repeat(30);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function row(id: string): ExplorerItem {
    const name = id.split('/').pop();
    return { id, parentId: 'logs/', name, displayPath: id, isFolder: false, extension: name.split('.').pop(),
        size: 99, lastModified: '2026-12-10T14:00:00Z' };
}

/** A WebDAV-like connector: no viewAs, no readHead, objects by id. */
function connector(objects: Record<string, Uint8Array>): Connector {
    const stream = (id: string) => new Blob([asBlobPart(objects[id])]).stream();
    return {
        itemCapabilities: () => ({}),
        downloadStream: (_scope: unknown, id: string) => of(stream(id)),
        readFile: (_scope: unknown, id: string) => of({ bytes: objects[id] }),
        mediaUrl: () => of({ presignedLink: 'https://dav.example/raw' }),
        item: (_scope: unknown, id: string) => of(row(id)),
    } as unknown as Connector;
}

describe('withLoneFileViews', () => {

    it('leaves a connector that has a viewAs of its own as it is', () => {
        const s3 = { viewAs: () => undefined } as unknown as Connector;
        expect(withLoneFileViews(s3, zone)).toBe(s3);
    });

    it('views a lone .gz or .zst as the file it holds, read-only, and nothing else', () => {
        const views = withLoneFileViews(connector({}), zone);

        expect(views.viewAs(row('logs/events.json.zst'))).toEqual({ id: 'logs/events.json.zst!/events.json', extension: 'json' });
        expect(views.viewAs(row('logs/app.log.gz'))).toEqual({ id: 'logs/app.log.gz!/app.log', extension: 'log' });
        expect(views.itemCapabilities(row('logs/app.log.gz'))).toEqual({ editText: false });
        for (const id of ['logs/a.tar.gz', 'logs/a.zip', 'logs/a.json']) {
            expect(views.viewAs(row(id)), id).toBeUndefined();
        }
        expect(views.viewAs({ ...row('logs/old.gz/'), isFolder: true })).toBeUndefined();
    });

    it('reads the file inside decoded, through every read the viewers make', async () => {
        const objects = {
            'logs/events.json.zst': zstdStored(encoder.encode(text)),
            'logs/app.log.gz': await gzip(encoder.encode(text)),
        };
        const views = withLoneFileViews(connector(objects), zone);

        for (const id of ['logs/events.json.zst!/events.json', 'logs/app.log.gz!/app.log']) {
            const stream = await firstValueFrom(views.downloadStream(SD, id));
            expect(decoder.decode(await readAll(stream)), id).toBe(text);
            expect(decoder.decode((await firstValueFrom(views.readFile(SD, id))).bytes), id).toBe(text);
        }
        const { presignedLink } = await firstValueFrom(views.mediaUrl(SD, 'logs/app.log.gz!/app.log'));
        expect(presignedLink).toMatch(/^blob:/);
        URL.revokeObjectURL(presignedLink);
    });

    it('describes the file inside by the archive\'s row, and passes every other id through', async () => {
        const objects = { 'logs/readme.txt': encoder.encode('plain') };
        const views = withLoneFileViews(connector(objects), zone);

        expect(await firstValueFrom(views.item(SD, 'logs/app.log.gz!/app.log'))).toEqual(expect.objectContaining({
            id: 'logs/app.log.gz!/app.log', parentId: 'logs/app.log.gz', name: 'app.log', extension: 'log', size: undefined,
        }));
        expect(decoder.decode((await firstValueFrom(views.readFile(SD, 'logs/readme.txt'))).bytes)).toBe('plain');
        expect(await firstValueFrom(views.mediaUrl(SD, 'logs/readme.txt'))).toEqual({ presignedLink: 'https://dav.example/raw' });
    });

    // Callers fall back on a missing readHead or link (GitHub would otherwise fetch a whole blob).
    it('adds none of the optional reads the connector lacks', () => {
        const views = withLoneFileViews(connector({}), zone);

        expect(views.readHead).toBeUndefined();
        expect(views.streamingUrl).toBeUndefined();
        expect(views.tabUrl).toBeUndefined();
    });

    // A public link to one file reads it at the id '': the view's id names no archive, so the
    // wrapper finds the file it handed out by remembering it.
    it('views a lone .gz whose row has no id of its own, as a public link to one file has', async () => {
        const views = withLoneFileViews(connector({ '': await gzip(encoder.encode(text)) }), zone);
        const file: ExplorerItem = { ...row('app.log.gz'), id: '', parentId: '' };

        const view = views.viewAs(file);
        const bytes = await readAll(await firstValueFrom(views.downloadStream(SD, view.id)));

        expect(view).toEqual({ id: '!/app.log', extension: 'log' });
        expect(decoder.decode(bytes)).toBe(text);
        expect(views.itemCapabilities({ ...file, id: view.id }).editText).toBe(false);
    });

    // Its head would cost a read of the whole archive: none for the file inside, the connector's elsewhere.
    it('reads no head of the file inside, and the connector\'s head of anything else', async () => {
        const head = new Blob(['head']);
        const own = { ...connector({}), readHead: vi.fn(() => of(head)) } as unknown as Connector;
        const views = withLoneFileViews(own, zone);

        expect(views.readHead(SD, 'logs/app.log.gz!/app.log', 10)).toBeUndefined();
        expect(await firstValueFrom(views.readHead(SD, 'logs/app.log.gz', 10))).toBe(head);
    });
});
