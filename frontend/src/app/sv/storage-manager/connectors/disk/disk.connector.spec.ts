import { NgZone } from '@angular/core';
import { firstValueFrom, lastValueFrom, toArray } from 'rxjs';
import { DiskEntry, DiskFailure, DiskPage, LocalDisk, TokenLifetime } from '../../../../service/runtime/local-disk';
import { ConnectionScope } from '../../common/connection-scope';
import { isUserFacing } from '../../../../service/user-facing-error';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { DiskConnector } from './disk.connector';
import { isDiskId } from './disk-ids';
import { SourceChangedError } from '../../service/multipart-errors';

/** A disk of folders, each a list of entries, paged `pageSize` at a time. */
class FakeDisk extends LocalDisk {
    readonly available = true;
    readonly opened: string[] = [];
    readonly closed: string[] = [];
    readonly tokens: [string, string, TokenLifetime][] = [];
    private cursors = new Map<string, { entries: DiskEntry[]; at: number }>();
    private next = 0;

    constructor(private folders: Record<string, DiskEntry[]>, private pageSize = 1000) {
        super();
    }

    async roots(): Promise<string[]> {
        return ['home', 'documents', 'drive-c'];
    }

    async openPage(_rootId: string, path: string, foldersOnly = false): Promise<DiskPage> {
        this.opened.push(path);
        const entries = this.folders[path];
        if (!entries) throw new DiskFailure('ENOENT', `ENOENT: no such file or directory, scandir '${path}'`);
        const listed = foldersOnly ? entries.filter(e => e.kind === 'folder') : entries;
        return this.page({ entries: listed, at: 0 });
    }

    async nextPage(cursor: string): Promise<DiskPage> {
        const open = this.cursors.get(cursor);
        if (!open) throw new DiskFailure('ECURSOR', 'This listing was closed. List the folder again.');
        this.cursors.delete(cursor);
        return this.page(open);
    }

    /** As the disk process does with a cursor left unread for a minute, or when it restarts. */
    forgetCursors(): void {
        this.cursors.clear();
    }

    async closePage(cursor: string): Promise<void> {
        this.closed.push(cursor);
        this.cursors.delete(cursor);
    }

    async stat(_rootId: string, path: string): Promise<DiskEntry | null> {
        const bare = path.replace(/\/$/, '');
        const parent = bare.slice(0, bare.lastIndexOf('/') + 1);
        const name = bare.slice(bare.lastIndexOf('/') + 1);
        return this.folders[parent]?.find(e => e.name === name) ?? null;
    }

    async token(rootId: string, path: string, lifetime: TokenLifetime): Promise<string> {
        this.tokens.push([rootId, path, lifetime]);
        return `svfile://r/token-${this.tokens.length}`;
    }

    private page(open: { entries: DiskEntry[]; at: number }): DiskPage {
        const entries = open.entries.slice(open.at, open.at + this.pageSize);
        const at = open.at + entries.length;
        if (at >= open.entries.length) return { entries };
        const cursor = `c${++this.next}`;
        this.cursors.set(cursor, { entries: open.entries, at });
        return { entries, cursor };
    }
}

const file = (name: string, size = 1, modified = 0): DiskEntry => ({ name, kind: 'file', size, modified });
const folder = (name: string, link = false): DiskEntry => ({ name, kind: 'folder', ...(link ? { link } : {}) });

describe('DiskConnector', () => {
    const scope: ConnectionScope = { connectionId: 'this-pc', rootId: 'home', connector: 'disk' };
    // Made inside each test: an NgZone forks the zone it is made in, and the describe's is sync.
    function connector(disk: LocalDisk): DiskConnector {
        return new DiskConnector(disk, new NgZone({ enableLongStackTrace: false }));
    }

    it('reads and never writes', () => {
        const caps = connector(new FakeDisk({})).capabilities();
        expect(caps.write).toBe(false);
        expect(caps.copy).toBe(true);
        expect(caps.view).toBe(true);
        expect(caps.download).toBe(false);
        expect(caps.delete).toBe(false);
        expect(caps.caseInsensitiveNames).toBe(true);
        expect(caps.share).toBe('none');
        expect(caps.search).toBe('client-walk');
    });

    it('lists the places as its roots', async () => {
        expect(await firstValueFrom(connector(new FakeDisk({})).listRoots('this-pc')))
            .toEqual(['home', 'documents', 'drive-c']);
    });

    describe('a folder', () => {
        it('pages it, with the folder read only and the Windows files left out of view', async () => {
            const disk = new FakeDisk({
                'docs/': [folder('a'), file('b.txt', 5, Date.UTC(2026, 0, 2)), file('desktop.ini'), file('Thumbs.db'), file('c.txt')],
            }, 3);
            const disks = connector(disk);

            const first = await firstValueFrom(disks.listItemsPage(scope, 'docs/'));
            expect(first.rows.map(r => r.name)).toEqual(['a', 'b.txt']);
            expect(first.rows[0]).toEqual(expect.objectContaining({ id: 'docs/a/', parentId: 'docs/', isFolder: true }));
            expect(first.rows[1]).toEqual(expect.objectContaining({
                id: 'docs/b.txt', size: 5, lastModified: '2026-01-02T00:00:00.000Z', permission: 'READ',
            }));
            expect(first.folderPermission).toBe('READ');
            expect(first.nextToken).toBe('3:c1');

            const second = await firstValueFrom(disks.listItemsPage(scope, 'docs/', { token: first.nextToken }));
            expect(second.rows.map(r => r.name)).toEqual(['c.txt']);
            expect(second.nextToken).toBeUndefined();
            expect(second.folderPermission).toBeUndefined();
        });

        it('lists the folder again and skips what was shown when its cursor has closed', async () => {
            const names = Array.from({ length: 7 }, (_, i) => `f${i}`);
            const disk = new FakeDisk({ 'docs/': names.map(n => file(n)) }, 3);
            const disks = connector(disk);

            const first = await firstValueFrom(disks.listItemsPage(scope, 'docs/'));
            const second = await firstValueFrom(disks.listItemsPage(scope, 'docs/', { token: first.nextToken }));
            disk.forgetCursors();
            const third = await firstValueFrom(disks.listItemsPage(scope, 'docs/', { token: second.nextToken }));

            expect([...first.rows, ...second.rows, ...third.rows].map(r => r.name)).toEqual(names);
            expect(third.nextToken).toBeUndefined();
            expect(disk.opened).toEqual(['docs/', 'docs/']);
        });

        it('lists the whole of it in listItems', async () => {
            const disk = new FakeDisk({ '': [file('1'), file('2'), file('3'), folder('x')] }, 2);

            const listing = await firstValueFrom(connector(disk).listItems(scope, ''));

            expect(listing.rows.map(r => r.id)).toEqual(['1', '2', '3', 'x/']);
            expect(listing.folderPermission).toBe('READ');
        });

        it('says in words that a folder is gone', async () => {
            const failure = await firstValueFrom(connector(new FakeDisk({})).listItemsPage(scope, 'gone/'))
                .catch(error => error);

            expect(failure).toBeInstanceOf(DiskFailure);
            expect(failure.message).toBe('This is no longer on this computer.');
            expect(isUserFacing(failure)).toBe(true);
        });

        it('refuses an id that is not a path under the root, before asking the disk', async () => {
            const disk = new FakeDisk({ '': [] });
            for (const id of ['../x/', '/etc/', 'a\\b/', 'C:/', 'a//b/', 'a/%2e%2e/']) {
                expect(isDiskId(id)).toBe(false);
                await expect(firstValueFrom(connector(disk).listItemsPage(scope, id))).rejects.toThrow();
            }
            expect(disk.opened).toEqual([]);
        });
    });

    it('finds one item with stat, folder or file', async () => {
        const disks = connector(new FakeDisk({ 'docs/': [folder('a'), file('b.txt', 3)] }));

        expect(await firstValueFrom(disks.item(scope, 'docs/a'))).toEqual(expect.objectContaining({ id: 'docs/a/', isFolder: true }));
        expect(await firstValueFrom(disks.item(scope, 'docs/b.txt'))).toEqual(expect.objectContaining({ id: 'docs/b.txt', size: 3 }));
        expect(await firstValueFrom(disks.item(scope, 'docs/b.txt/'))).toBeUndefined();
        expect(await firstValueFrom(disks.item(scope, 'docs/none'))).toBeUndefined();
    });

    it('answers ancestors from the id', async () => {
        const chain = await firstValueFrom(connector(new FakeDisk({})).ancestors(scope, 'a/b/'));

        expect(chain.map(i => [i.id, i.parentId, i.name])).toEqual([['', '', 'home'], ['a/', '', 'a'], ['a/b/', 'a/', 'b']]);
    });

    describe('the walk', () => {
        it('walks every page of every folder, a zero-size entry per folder, depth first', async () => {
            const disk = new FakeDisk({
                'top/': [folder('a'), file('1.txt'), folder('empty'), file('desktop.ini')],
                'top/a/': [file('2.txt'), file('3.txt'), file('4.txt')],
                'top/empty/': [],
            }, 2);

            const pages = await lastValueFrom(connector(disk).listPaged(scope, 'top/').pipe(toArray()));
            const keys = pages.flatMap(page => page.files.map(f => [f.key, f.size]));

            expect(keys).toEqual([
                ['top/', 0], ['top/a/', 0], ['top/1.txt', 1], ['top/empty/', 0], ['top/desktop.ini', 1],
                ['top/a/2.txt', 1], ['top/a/3.txt', 1], ['top/a/4.txt', 1],
            ]);
            expect(pages.at(-1).nextContinuationToken).toBeUndefined();
        });

        it('walks past WebDAV\'s 10,000 folders, for there is no second route to any of them', async () => {
            const names = Array.from({ length: 10_050 }, (_, i) => `d${i}`);
            const folders: Record<string, DiskEntry[]> = { '': names.map(n => folder(n)) };
            for (const n of names) folders[`${n}/`] = [];

            const pages = await lastValueFrom(connector(new FakeDisk(folders)).listPaged(scope, '').pipe(toArray()));

            expect(pages.reduce((n, p) => n + p.files.length, 0)).toBe(10_050);
        });

        it('picks up a paused walk where it stopped, walking nothing twice', async () => {
            const disk = new FakeDisk({
                '': [folder('a'), folder('b')], 'a/': [file('1'), folder('c')], 'a/c/': [file('2')], 'b/': [file('3')],
            });
            const disks = connector(disk);
            const first = await firstValueFrom(disks.listPaged(scope, ''));
            const rest = await lastValueFrom(disks.listPaged(scope, '', first.nextContinuationToken).pipe(toArray()));

            expect([first, ...rest].flatMap(p => p.files.map(f => f.key)))
                .toEqual(['a/', 'b/', 'a/1', 'a/c/', 'a/c/2', 'b/3']);
            expect(disk.opened).toEqual(['', 'a/', 'a/c/', 'b/']);
        });

        it('passes by a subfolder it may not open or that has gone, and fails for the folder it was asked to walk', async () => {
            const disk = new FakeDisk({
                '': [folder('locked'), folder('gone'), folder('ok')], 'ok/': [file('a')],
            });
            const openPage = disk.openPage.bind(disk);
            vi.spyOn(disk, 'openPage').mockImplementation(async (root, path, ...rest) => {
                if (path === 'locked/') throw new DiskFailure('EPERM', 'operation not permitted');
                return openPage(root, path, ...rest);
            });

            const pages = await lastValueFrom(connector(disk).listPaged(scope, '').pipe(toArray()));
            expect(pages.flatMap(p => p.files.map(f => f.key))).toEqual(['locked/', 'gone/', 'ok/', 'ok/a']);

            await expect(lastValueFrom(connector(disk).listPaged(scope, 'locked/'))).rejects.toThrow('Windows did not allow');
        });

        it('never descends into a link', async () => {
            const disk = new FakeDisk({ '': [folder('loop', true), file('a')], 'loop/': [file('b')] });

            const pages = await lastValueFrom(connector(disk).listPaged(scope, '').pipe(toArray()));

            expect(pages.flatMap(p => p.files.map(f => f.key))).toEqual(['a']);
            expect(disk.opened).toEqual(['']);
        });
    });

    describe('reading', () => {
        let fetched: [string, RequestInit][];

        beforeEach(() => {
            fetched = [];
            vi.spyOn(window, 'fetch').mockImplementation(async (url, init) => {
                fetched.push([String(url), init]);
                return new Response('hello world', { status: 200 });
            });
        });

        it('reads a file through a one-fetch token', async () => {
            const disk = new FakeDisk({});
            const stored = await firstValueFrom(connector(disk).readFile(scope, 'a/b.txt'));

            expect(new TextDecoder().decode(stored.bytes)).toBe('hello world');
            expect(disk.tokens).toEqual([['home', 'a/b.txt', 'fetch']]);
            expect(fetched[0][0]).toBe('svfile://r/token-1');
        });

        it('reads a head with a Range', async () => {
            const head = await firstValueFrom(connector(new FakeDisk({})).readHead(scope, 'a.bin', 5));

            expect(new Headers(fetched[0][1].headers).get('Range')).toBe('bytes=0-4');
            expect(head.size).toBe(5);
        });

        it('streams a folder as nothing, so a copy makes it a folder', async () => {
            const disk = new FakeDisk({});
            const stream = await firstValueFrom(connector(disk).downloadStream(scope, 'a/empty/'));

            expect((await stream.getReader().read()).done).toBe(true);
            expect(disk.tokens).toEqual([]);
        });

        it('gives a viewer a token that lasts while the page does', async () => {
            const disk = new FakeDisk({});
            const link = await firstValueFrom(connector(disk).mediaUrl(scope, 'clip.webm'));

            expect(link).toEqual({ presignedLink: 'svfile://r/token-1' });
            expect(disk.tokens).toEqual([['home', 'clip.webm', 'viewer']]);
        });

        describe('a span, for a copy in parts', () => {
            /** What main answers a Range of a file of `size` bytes: the span, and the size now. */
            const ranged = (size: number) => vi.mocked(window.fetch).mockImplementation(async (url, init) => {
                fetched.push([String(url), init]);
                const [, a, b] = /bytes=(\d+)-(\d+)/.exec(new Headers(init?.headers).get('Range'))!;
                return new Response(new Uint8Array(Number(b) - Number(a) + 1), {
                    status: 206, headers: { 'Content-Range': `bytes ${a}-${b}/${size}` },
                });
            });

            it('reads just that span, through a one-fetch token, as one Blob', async () => {
                ranged(100);
                const disk = new FakeDisk({});

                const part = await firstValueFrom(connector(disk).readRange(scope, 'a/big.bin', { start: 16, end: 48 }, 100));

                expect(part).toBeInstanceOf(Blob);
                expect(part.size).toBe(32);
                // The wire's end is inclusive; the span's is not.
                expect(new Headers(fetched[0][1].headers).get('Range')).toBe('bytes=16-47');
                expect(disk.tokens).toEqual([['home', 'a/big.bin', 'fetch']]);
            });

            it('fails a file whose size changed since it was listed, rather than mixing two revisions', async () => {
                ranged(120);

                const failure = await firstValueFrom(connector(new FakeDisk({})).readRange(scope, 'a.bin', { start: 0, end: 10 }, 100))
                    .catch(e => e);

                expect(failure).toBeInstanceOf(SourceChangedError);
            });

            it('fails a 200, the whole file, rather than take it for the span', async () => {
                vi.mocked(window.fetch).mockResolvedValue(new Response(new Uint8Array(11)));
                const failure = await firstValueFrom(connector(new FakeDisk({})).readRange(scope, 'a.bin', { start: 0, end: 5 }, 11))
                    .catch(e => e);

                expect(failure).toBeInstanceOf(SourceChangedError);
            });

            it('reports a failed read as the disk\'s, not as a lost connection the S3 write would take as its own', async () => {
                vi.mocked(window.fetch).mockRejectedValue(new TypeError('Failed to fetch'));

                const failure = await firstValueFrom(connector(new FakeDisk({})).readRange(scope, 'a.bin', { start: 0, end: 5 }, 10))
                    .catch(e => e);

                expect(failure).not.toBeInstanceOf(TypeError);
                expect(failure).toBeInstanceOf(DiskFailure);
            });

            it('aborts the fetch when it is let go before the answer', async () => {
                let signal: AbortSignal | undefined;
                vi.mocked(window.fetch).mockImplementation((_url, init) => {
                    signal = init?.signal ?? undefined;
                    return new Promise<Response>(() => undefined);
                });

                const reading = connector(new FakeDisk({})).readRange(scope, 'a.bin', { start: 0, end: 5 }, 10).subscribe();
                await vi.waitFor(() => expect(signal).toBeDefined());
                reading.unsubscribe();

                expect(signal!.aborted).toBe(true);
            });

            it('cancels the body when it is let go mid-read', async () => {
                let cancelled = false;
                vi.mocked(window.fetch).mockResolvedValue(new Response(new ReadableStream({
                    // A turn per chunk, as a network body arrives: a synchronous one would starve the timer below.
                    pull: controller => new Promise<void>(resolve => setTimeout(() => {
                        if (!cancelled) { controller.enqueue(new Uint8Array(1)); }
                        resolve();
                    }, 1)),
                    cancel: () => { cancelled = true; },
                }), { status: 206, headers: { 'Content-Range': 'bytes 0-1048575/2097152' } }));

                const reading = connector(new FakeDisk({})).readRange(scope, 'a.bin', { start: 0, end: 1048576 }, 2097152).subscribe();
                await new Promise(resolve => setTimeout(resolve, 10));
                reading.unsubscribe();

                await vi.waitFor(() => expect(cancelled).toBe(true));
            });
        });

        it('says a file that is gone is gone', async () => {
            vi.mocked(window.fetch).mockResolvedValue(new Response('', { status: 404 }));

            const failure = await firstValueFrom(connector(new FakeDisk({})).readFile(scope, 'x')).catch(e => e);

            expect(failure.message).toBe('This is no longer on this computer.');
        });
    });

    it('refuses every write', async () => {
        const disks = connector(new FakeDisk({}));
        for (const write of [
            disks.createFolder(scope, '', 'x'), disks.delete(scope, 'a'), disks.deletePrefix(scope, 'a/'),
            disks.copy(), disks.upload(), disks.writeFile(), disks.setProperties(), disks.share(),
        ]) {
            await expect(firstValueFrom(write)).rejects.toBeInstanceOf(UnsupportedByConnector);
        }
    });
});
