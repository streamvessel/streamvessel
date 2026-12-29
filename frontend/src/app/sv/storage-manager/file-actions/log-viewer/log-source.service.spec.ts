import { NgZone } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of } from 'rxjs';
import { ExplorerItem } from '../../common/explorer-item';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { withLoneFileViews } from '../../connectors/lone-file-views';
import { Connector } from '../../connectors/connector';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { LogSource } from './log-source.service';
import { asBlobPart } from '../../common/read-to-blob';

function row(id: string, isFolder = false): ExplorerItem {
    const name = id.replace(/\/$/, '').split('/').pop();
    return { id, parentId: '', name, displayPath: id, isFolder, extension: isFolder ? '' : 'gz' };
}

describe('LogSource.read', () => {
    const SD = { connectionId: 'c', rootId: 'b' };
    const stream = (bytes: Uint8Array) => new Blob([asBlobPart(bytes)]).stream();
    const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

    async function gzip(value: string): Promise<Uint8Array> {
        const compressed = new Blob([value]).stream().pipeThrough(new CompressionStream('gzip'));
        return new Uint8Array(await new Response(compressed).arrayBuffer());
    }

    function source(connector: Connector = fakeConnector()): LogSource {
        TestBed.configureTestingModule({ providers: [{ provide: ConnectorRegistry, useValue: fakeRegistry(connector) }] });
        return TestBed.inject(LogSource);
    }

    /** WebDAV, Drive and GitHub have no viewAs of their own: the registry gives them `withLoneFileViews`'s. */
    function withoutViewAs() {
        const connector = fakeConnector();
        delete (connector as { viewAs?: unknown }).viewAs;
        return connector;
    }

    // Their .log.gz arrives compressed, and the view gunzips it; the read takes the view's bytes.
    it('gunzips a .gz a connector hands over compressed', async () => {
        const connector = withoutViewAs();
        connector.downloadStream.mockReturnValue(of(stream(await gzip('{"a":1}\n'))));

        const bytes = await firstValueFrom(source(withLoneFileViews(connector, new NgZone({ enableLongStackTrace: false }))).read(SD, row('logs/app.log.gz')));

        expect(text(bytes)).toBe('{"a":1}\n');
        expect(connector.downloadStream).toHaveBeenCalledWith(SD, 'logs/app.log.gz');
    });

    /** 200 lines like a Datadog archive's, as the zstd fixture below holds them. */
    const lines = (n: number) => Array.from({ length: n }, (_, i) => JSON.stringify({
        date: new Date(Date.UTC(2026, 11, 10, 14, 0, i)).toISOString(), status: ['info', 'warn', 'error'][i % 3],
        message: `request ${i * 7919 % 1000}`,
    })).join('\n') + '\n';

    // Node's zlib.zstdCompressSync of lines(200), then of a second frame: a writer may emit several.
    const ZSTD =
        'KLUv/WCIOv0bACbrWxxgTZIOCoxo0HLqUEkLAHaf7L33lgn+BCoAhEQObQBQAEkA7PELJ1cyax469jIOsSKdEatuaFM4CyFJCglp' +
        'l6nXjg2pqBCV1RhZr8d4YDAWFxYHBsIEASoOEhDRWEhALBgLCI3GouEQOB4UHBiOgqMhEYEQ0TgEjgNCCAEhBYQUDA0IB+ZATT4K' +
        'jkUEQsJBETNbcliGRqRijTyWoxUSh+RP2qtNDQ3VNUaMzqZSRyJUqGXypoVjD5WmOjNG6lyhp1hxSBkZzpUv7RUVqWa7PTK33LDE' +
        'iJRU1+bZlCMr01gD8+/XbSa6Ne1i203lyfl9lTOcSIpXLOPRhUiSZksOy9CIVKyRR1J4hdXpk5RX1nCIF2ksRjtSYUnkhbRJZYcT' +
        'SfGKZZzjhTwWGQAVB+9apZ29d6udTmW1VM1K15a2LN22Twl9dNVjf5Pyled/6TYT3Zp2se2m8vO/7zNPk/rqsulu+Tl951xmo6se' +
        '+5uUrxyBqaiBcHRla38DEceISECSDxJAEPgVHIKEwIIQRE4THuQPboGYldZjGx4iyF2pZyx4CJE72Xlq0di16kIxa2fkTj2zVmB9' +
        'rcVjm9zneIgmoYYMEjSQkKA6PEAa9694TB53Lnj8Izd3+I6X9AR9MEDYIwWCrnlHReO+rggeEuSuv/E73I6bsmf2aXO8z/bouqM0' +
        '4051d1S83O3DY5zcvwWChwi52+W8mzb/9lV/1nd3dFfc0fB4PO7x35E07rfesTDuKTimlZlRVpRb5dwdtRR3KP3vEDPue+t/tmy5' +
        '58Wx3gE+7qGd8tHXY8SDaA1y9wSP4gvC4xu5pVmBB0I0DSRM0CBBJXhMWF+34QEcN8uaVf7WapxYYkeJE2lMGOkdKMKj+ztwcuEZ' +
        '0Hvm7662KCHulROhVpif3qEq9qnBI9V9guGRTn4a8kwooYOECTQkkKANHoN+rIbH0B/H78AZXPcNg5D5vlvrvmEQNt93eQ2tm98v' +
        '8qq3KHSfqSn9lsTXmWrJeibndxZgOZbvW1KfZPWsemU6XrDqVJS8OlhuX7Ry5if1uyqG3c+y/T4q33nGFUzLOf0toDmT+12qy5zT' +
        '4MKZM7nfXTFGihfaMt7vkxliQdzpZemILV/pF4ItnWIlxu/3iR1JlGzbJiYwdKcUq+yDtmaYPTubWcQwh3ZGqoF5mD8ZE8Y49Zod' +
        'pioGQFUotS/9IA5xAAB7InRhaWwiOnRydWV9Cg==';

    it('decodes zstd, every frame of it, which no browser decompresses natively', async () => {
        const connector = withoutViewAs();
        const bytes = Uint8Array.from(atob(ZSTD), c => c.charCodeAt(0));
        connector.downloadStream.mockReturnValue(of(stream(bytes)));

        const decoded = await firstValueFrom(source(withLoneFileViews(connector, new NgZone({ enableLongStackTrace: false }))).read(SD, row('dd/archive_143201.1234.x.json.zst')));

        expect(bytes.length).toBeLessThan(1000);
        expect(text(decoded)).toBe(lines(200) + '{"tail":true}\n');
    });

    // Stored with `Content-Encoding: zstd`, the browser has already decoded it.
    it('passes a .zst through when its bytes are no longer zstd', async () => {
        const connector = withoutViewAs();
        connector.downloadStream.mockReturnValue(of(stream(new TextEncoder().encode('{"a":1}\n'))));

        expect(text(await firstValueFrom(source(withLoneFileViews(connector, new NgZone({ enableLongStackTrace: false }))).read(SD, row('dd/a.json.zst'))))).toBe('{"a":1}\n');
    });

    // A .log.gz inside a zip, or a gzipped log not named so: no view covers it, so it is decoded here.
    it('gunzips a file no view covers', async () => {
        const connector = fakeConnector();
        connector.downloadStream.mockReturnValue(of(stream(await gzip('{"a":1}\n'))));

        const bytes = await firstValueFrom(source(connector).read(SD, row('logs.zip!/app.log.gz')));

        expect(text(bytes)).toBe('{"a":1}\n');
        expect(connector.downloadStream).toHaveBeenCalledWith(SD, 'logs.zip!/app.log.gz');
    });

    it('reads the view S3 offers in place of a .gz, as it is', async () => {
        const connector = fakeConnector();
        connector.viewAs.mockReturnValue({ id: 'logs/app.log.gz!/app.log', extension: 'log' });
        connector.downloadStream.mockReturnValue(of(stream(new TextEncoder().encode('plain\n'))));

        const bytes = await firstValueFrom(source(connector).read(SD, row('logs/app.log.gz')));

        expect(text(bytes)).toBe('plain\n');
        expect(connector.downloadStream).toHaveBeenCalledWith(SD, 'logs/app.log.gz!/app.log');
    });
});

describe('LogSource.find', () => {
    const SD = { connectionId: 'c', rootId: 'b' };

    it('finds log files in the folder and two levels below it, and nothing deeper', async () => {
        // logs/ → http_requests/ → 20261019/ → too-deep/
        const tree: Record<string, ExplorerItem[]> = {
            'logs/': [row('logs/top.log'), row('logs/readme.txt'), row('logs/http_requests/', true)],
            'logs/http_requests/': [row('logs/http_requests/20261019/', true)],
            'logs/http_requests/20261019/': [row('logs/http_requests/20261019/a.log.gz'),
                row('logs/http_requests/20261019/too-deep/', true)],
            'logs/http_requests/20261019/too-deep/': [row('logs/http_requests/20261019/too-deep/b.log')],
        };
        const connector = fakeConnector();
        connector.listItems.mockImplementation((_, id: string) => of({ rows: tree[id] ?? [] }));
        TestBed.configureTestingModule({ providers: [{ provide: ConnectorRegistry, useValue: fakeRegistry(connector) }] });

        TestBed.inject(LogSource).find(SD, row('logs/', true)).subscribe(files => {
            expect(files.map(f => f.item.name).sort()).toEqual(['a.log.gz', 'top.log']);
            expect(connector.listItems).not.toHaveBeenCalledWith(SD, 'logs/http_requests/20261019/too-deep/');
            ;
        });
    });

    /** `vaults` resources, each logging every hour of `days` days of December 2026. */
    function azureArchive(vaults: number, days: number): ConnectorRegistry {
        const two = (n: number) => String(n).padStart(2, '0');
        const range = (n: number, name: (i: number) => string) => Array.from({ length: n }, (_, i) => name(i));
        const levels = [['resourceId='], ['SUBSCRIPTIONS'], ['S'], ['RESOURCEGROUPS'], ['G'], ['PROVIDERS'], ['MICROSOFT.KEYVAULT'],
            ['VAULTS'], range(vaults, i => `V${i}`), ['y=2026'], ['m=12'], range(days, i => `d=${two(i + 1)}`), range(24, i => `h=${two(i)}`), ['m=00']];
        const connector = fakeConnector();
        connector.listItems.mockImplementation((_, id: string) => {
            const depth = id.split('/').length - 1;
            return of({ rows: depth < levels.length ? levels[depth].map(name => row(`${id}${name}/`, true)) : [row(`${id}PT1H.json`)] });
        });
        return fakeRegistry(connector);
    }

    it('follows an Azure Monitor archive to its files, from the container or a folder inside it', async () => {
        TestBed.configureTestingModule({ providers: [{ provide: ConnectorRegistry, useValue: azureArchive(1, 1) }] });
        const source = TestBed.inject(LogSource);

        expect((await firstValueFrom(source.find(SD, row('', true)))).length).toBe(24);
        expect((await firstValueFrom(source.find(SD, row('resourceId=/SUBSCRIPTIONS/S/', true)))).length).toBe(24);
    });

    // Depth first, the last-named resource took the whole budget and the others looked empty.
    it('spends its folders on the newest hours of every resource in an Azure Monitor archive', async () => {
        TestBed.configureTestingModule({ providers: [{ provide: ConnectorRegistry, useValue: azureArchive(3, 30) }] });

        const ids = (await firstValueFrom(TestBed.inject(LogSource).find(SD, row('', true)))).map(f => f.item.id);

        for (const vault of ['V0', 'V1', 'V2']) {
            expect(ids.some(id => id.includes(`/${vault}/y=2026/m=12/d=30/h=23/`)), vault).toBe(true);
            expect(ids.some(id => id.includes(`/${vault}/y=2026/m=12/d=01/`)), vault).toBe(false);
        }
    });

    // A Datadog archive keeps a folder an hour: a year of them is far more folders than a walk lists.
    function archive(days: number): ConnectorRegistry {
        const dayFolders = Array.from({ length: days }, (_, i) =>
            row(`dd/dt=${new Date(Date.UTC(2025, 11, 11 + i)).toISOString().slice(0, 10).replaceAll('-', '')}/`, true));
        const connector = fakeConnector();
        connector.listItems.mockImplementation((_, id: string) => {
            if (id === 'dd/') { return of({ rows: dayFolders }); }
            if (/hour=\d+\/$/.test(id)) { return of({ rows: [row(`${id}archive_000000.0000.x.json.gz`)] }); }
            return of({ rows: Array.from({ length: 24 }, (_, h) => row(`${id}hour=${String(h).padStart(2, '0')}/`, true)) });
        });
        return fakeRegistry(connector);
    }

    // Breadth first, 365 day folders took the whole budget and no hour was ever listed.
    it('spends its folders on the hours of the newest days of a year-long layout by date', async () => {
        TestBed.configureTestingModule({ providers: [{ provide: ConnectorRegistry, useValue: archive(365) }] });

        const files = await firstValueFrom(TestBed.inject(LogSource).find(SD, row('dd/', true)));
        const ids = files.map(f => f.item.id);

        expect(ids.length).toBeGreaterThan(300);
        expect(ids).toContain('dd/dt=20261210/hour=23/archive_000000.0000.x.json.gz');
        expect(ids).toContain('dd/dt=20261201/hour=00/archive_000000.0000.x.json.gz');
        expect(ids.some(id => id.startsWith('dd/dt=20261101/'))).toBe(false);
    });
});
