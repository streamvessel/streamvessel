import { NgZone } from '@angular/core';
import { firstValueFrom, lastValueFrom, Observable, toArray } from 'rxjs';
import { DiskEntry, DiskFailure, DiskItem, DiskPage, LocalDisk, OnDiskBytes, TokenLifetime, TrashOutcome } from '../../../../service/runtime/local-disk';
import { NameTakenError } from '../../service/dto/name-taken';
import { FileHandle } from '../../../common/directives/file-drop-area/dropped-files';
import { S3Object } from '../../service/dto/s3-object';
import { ConnectionScope } from '../../common/connection-scope';
import { isUserFacing } from '../../../../service/user-facing-error';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { DiskConnector } from './disk.connector';
import { diskRootLabel, isDiskId } from './disk-ids';
import { SourceChangedError } from '../../service/multipart-errors';
import { DeleteDeclinedError } from '../../service/dto/delete-summary';
import { SourceLinkRefused } from '../../common/fetchable-link';
import { ArchiveReaderService } from '../archive/archive-reader.service';
import { ArchiveError } from '../../common/archive/archive-index';
import { makeTar, makeZip } from '../../common/archive/testing/archive-fixtures';
import { ExplorerItem } from '../../common/explorer-item';
import { HiddenItemsSetting, SHOW_HIDDEN_ITEMS_KEY } from './hidden-items.service';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';

/** A disk of folders, each a list of entries, paged `pageSize` at a time. */
class FakeDisk extends LocalDisk {
    readonly available = true;
    readonly trashName = 'the Trash';
    readonly opened: string[] = [];
    readonly closed: string[] = [];
    readonly tokens: [string, string, TokenLifetime][] = [];
    private cursors = new Map<string, { entries: DiskEntry[]; at: number }>();
    private next = 0;

    constructor(readonly folders: Record<string, DiskEntry[]>, private pageSize = 1000) {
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

    /** Every write asked of it, in order, as `op args…`. */
    readonly writes: string[] = [];
    /** What the next `trash` answers per item; trashed where absent. */
    trashAnswer: (item: DiskItem) => TrashOutcome = () => ({ outcome: 'trashed' });
    readonly trashCalls: DiskItem[][] = [];
    /** For each of `trashCalls`, whether it was to skip the bin. */
    readonly trashedForGood: boolean[] = [];
    picked = '';
    failRename?: DiskFailure;
    removing?: Promise<number>;

    failMkdir?: DiskFailure;
    async mkdir(rootId: string, path: string): Promise<void> {
        if (this.failMkdir) throw this.failMkdir;
        this.writes.push(`mkdir ${rootId}:${path}`);
    }
    async holds(rootId: string, path: string, innerRootId: string, innerPath: string): Promise<boolean> {
        this.writes.push(`holds ${rootId}:${path} ${innerRootId}:${innerPath}`);
        return rootId === 'home' && innerRootId === 'documents' && path === 'Documents/';
    }
    async rename(rootId: string, path: string, newName: string): Promise<void> {
        if (this.failRename) throw this.failRename;
        this.writes.push(`rename ${rootId}:${path} ${newName}`);
    }
    /** What `moveFolder` answers: moved whole, or left to the walk. */
    movesWhole = true;
    async moveFolder(rootId: string, path: string, toRootId: string, toPath: string): Promise<boolean> {
        this.writes.push(`moveFolder ${rootId}:${path} ${toRootId}:${toPath} ${this.movesWhole ? 'moved' : 'walk'}`);
        return this.movesWhole;
    }
    /** Holds each `copy` until released, where set; records whether it was given up on. */
    copyHeld?: Promise<void>;
    copyAborted = false;
    async copy(rootId: string, path: string, toRootId: string, toPath: string, move: boolean, onBytes?: OnDiskBytes,
               signal?: AbortSignal): Promise<{ size: number }> {
        signal?.addEventListener('abort', () => { this.copyAborted = true; });
        await this.copyHeld;
        onBytes?.(3);
        this.writes.push(`${move ? 'move' : 'copy'} ${rootId}:${path} ${toRootId}:${toPath}`);
        return { size: 3 };
    }
    async saveUrl(url: string, rootId: string, path: string, onBytes?: OnDiskBytes): Promise<{ size: number }> {
        onBytes?.(7);
        this.writes.push(`saveUrl ${url} ${rootId}:${path}`);
        return { size: 7 };
    }
    isOnDisk(): boolean { return this.picked !== ''; }
    async copyFromFile(file: File, rootId: string, path: string): Promise<{ size: number }> {
        this.writes.push(`copyFromFile ${file.name} ${rootId}:${path}`);
        return { size: 2 };
    }
    async writeBlob(rootId: string, path: string, blob: Blob, mark: boolean): Promise<{ size: number }> {
        this.writes.push(`writeBlob ${rootId}:${path} ${blob.size} ${mark ? 'marked' : 'unmarked'}`);
        return { size: blob.size };
    }
    async writeBytes(rootId: string, path: string, bytes: Uint8Array, mark: boolean): Promise<{ size: number }> {
        this.writes.push(`writeBytes ${rootId}:${path} ${bytes.byteLength} ${mark ? 'marked' : 'unmarked'}`);
        return { size: bytes.byteLength };
    }
    removeEmptied(rootId: string, paths: string[]): Promise<number> {
        this.writes.push(`removeEmptied ${rootId}:${paths.join(',')}`);
        return this.removing ?? Promise.resolve(paths.length);
    }
    /** Holds each `trash` until released, where set. */
    trashHeld?: Promise<void>;
    trashOpen = 0;
    trashMostOpen = 0;
    /** What `trashable` answers per item; all taken by default. */
    takes: (item: DiskItem) => boolean = () => true;
    async trashable(items: DiskItem[]): Promise<boolean[]> {
        return items.map(item => this.takes(item));
    }
    async space(rootIds: string[]): Promise<null[]> {
        return rootIds.map(() => null);
    }
    async trash(items: DiskItem[], forGood = false): Promise<TrashOutcome[]> {
        this.trashCalls.push(items);
        this.trashedForGood.push(forGood);
        this.trashMostOpen = Math.max(this.trashMostOpen, ++this.trashOpen);
        await this.trashHeld;
        this.trashOpen--;
        return items.map(item => this.trashAnswer(item));
    }
    async showInFolder(rootId: string, path: string): Promise<void> { this.writes.push(`show ${rootId}:${path}`); }
    /** The pinned folders, as main would list them; `picks` is what its folder picker answers next. */
    pinned: { id: string; name: string }[] = [];
    picks?: { id: string; name: string };
    async pins(): Promise<{ id: string; name: string }[]> { return this.pinned; }
    async pin(): Promise<{ id: string; name: string } | undefined> {
        if (this.picks) this.pinned = [...this.pinned, this.picks];
        return this.picks;
    }
    async unpin(id: string): Promise<void> {
        this.writes.push(`unpin ${id}`);
        this.pinned = this.pinned.filter(pin => pin.id !== id);
    }
    /** Each folder watched, and whether its watch was stopped; `fire` calls its `changed`. */
    readonly watching: { at: string; changed: () => void; stopped: boolean }[] = [];
    async watch(rootId: string, path: string, changed: () => void): Promise<() => void> {
        const entry = { at: `${rootId}:${path}`, changed, stopped: false };
        this.watching.push(entry);
        return () => { entry.stopped = true; };
    }
    async openWithDefault(rootId: string, path: string): Promise<boolean> { this.writes.push(`open ${rootId}:${path}`); return true; }
    /** Each drag handed to the OS, by its items' root and id. */
    readonly draggedOut: string[][] = [];
    dragOut(items: DiskItem[]): boolean {
        this.draggedOut.push(items.map(item => `${item.rootId}:${item.path}`));
        return true;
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
    function connector(disk: LocalDisk, hidden = new HiddenItemsSetting(new FakeKeyValueStorage())): DiskConnector {
        return new DiskConnector(disk, new NgZone({ enableLongStackTrace: false }), new ArchiveReaderService(), hidden);
    }
    const hiddenFile = (name: string): DiskEntry => ({ ...file(name), hidden: true });
    const hiddenFolder = (name: string): DiskEntry => ({ ...folder(name), hidden: true });

    it('reads and writes, deleting to the Recycle Bin', () => {
        const caps = connector(new FakeDisk({})).capabilities();
        expect(caps.write).toBe(true);
        expect(caps.copy).toBe(true);
        expect(caps.move).toBe(true);
        expect(caps.rename).toBe(true);
        expect(caps.editText).toBe(true);
        expect(caps.view).toBe(true);
        expect(caps.download).toBe(false);
        expect(caps.delete).toBe(true);
        expect(caps.trash).toBe(true);
        expect(caps.emptyFoldersVanish).toBe(false);
        expect(caps.stopFolderDelete).toBe(false);
        expect(caps.caseInsensitiveNames).toBe(true);
        expect(caps.share).toBe('none');
        expect(caps.search).toBe('client-walk');
    });

    it('lists the places as its roots', async () => {
        expect(await firstValueFrom(connector(new FakeDisk({})).listRoots('this-pc')))
            .toEqual(['home', 'documents', 'drive-c']);
    });

    describe('a folder', () => {
        it('pages it, with every row writable and the Windows files left out of view', async () => {
            const disk = new FakeDisk({
                'docs/': [folder('a'), file('b.txt', 5, Date.UTC(2026, 0, 2)), file('desktop.ini'), file('Thumbs.db'), file('c.txt')],
            }, 3);
            const disks = connector(disk);

            const first = await firstValueFrom(disks.listItemsPage(scope, 'docs/'));
            expect(first.rows.map(r => r.name)).toEqual(['a', 'b.txt']);
            expect(first.rows[0]).toEqual(expect.objectContaining({ id: 'docs/a/', parentId: 'docs/', isFolder: true }));
            expect(first.rows[1]).toEqual(expect.objectContaining({
                id: 'docs/b.txt', size: 5, lastModified: '2026-01-02T00:00:00.000Z', permission: 'FULL',
            }));
            expect(first.folderPermission).toBe('FULL');
            expect(first.nextToken).toBe('3:c1');

            const second = await firstValueFrom(disks.listItemsPage(scope, 'docs/', { token: first.nextToken }));
            expect(second.rows.map(r => r.name)).toEqual(['c.txt']);
            expect(second.nextToken).toBeUndefined();
            expect(second.folderPermission).toBeUndefined();
        });

        it('leaves out what the disk marks hidden until Show hidden items is on, and remembers it', async () => {
            const disk = new FakeDisk({ '': [hiddenFolder('.cache'), hiddenFolder('AppData'), folder('Documents'), hiddenFile('.bashrc'), file('notes.txt')] });
            const store = new FakeKeyValueStorage();
            const hidden = new HiddenItemsSetting(store);
            const disks = connector(disk, hidden);

            expect((await firstValueFrom(disks.listItemsPage(scope, ''))).rows.map(r => r.name)).toEqual(['Documents', 'notes.txt']);
            expect((await firstValueFrom(disks.listItems(scope, ''))).rows.map(r => r.name)).toEqual(['Documents', 'notes.txt']);

            await hidden.set(true);
            expect((await firstValueFrom(disks.listItemsPage(scope, ''))).rows.map(r => r.name))
                .toEqual(['.cache', 'AppData', 'Documents', '.bashrc', 'notes.txt']);
            expect(await store.get(SHOW_HIDDEN_ITEMS_KEY)).toBe(true);

            const nextRun = connector(disk, new HiddenItemsSetting(store));
            expect((await firstValueFrom(nextRun.listItemsPage(scope, ''))).rows.length).toBe(5);
        });

        it('keeps desktop.ini out of view even with hidden items shown', async () => {
            const hidden = new HiddenItemsSetting(new FakeKeyValueStorage());
            await hidden.set(true);
            const disk = new FakeDisk({ '': [{ ...file('desktop.ini'), hidden: true }, file('a.txt')] });

            expect((await firstValueFrom(connector(disk, hidden).listItemsPage(scope, ''))).rows.map(r => r.name)).toEqual(['a.txt']);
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
            expect(listing.folderPermission).toBe('FULL');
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

        expect(chain.map(i => [i.id, i.parentId, i.name])).toEqual([['', '', 'Home'], ['a/', '', 'a'], ['a/b/', 'a/', 'b']]);
    });

    describe('the walk', () => {
        // Hidden items included: a copy or move of a folder takes them with it.
        it('walks every page of every folder, a zero-size entry per folder, depth first', async () => {
            const disk = new FakeDisk({
                'top/': [folder('a'), file('1.txt'), folder('empty'), file('desktop.ini')],
                'top/a/': [file('2.txt'), file('3.txt'), hiddenFile('4.txt')],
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

    describe('pins', () => {
        it('lists the pins after the other roots, each named by its folder', async () => {
            const disk = new FakeDisk({});
            disk.pinned = [{ id: 'pin-abcdefghij', name: 'Projects' }];
            const disks = connector(disk);
            vi.spyOn(disk, 'roots').mockResolvedValue(['home', 'drive-c', 'pin-abcdefghij']);

            expect(await firstValueFrom(disks.listRoots('this-pc'))).toEqual(['home', 'drive-c', 'pin-abcdefghij']);
            expect(diskRootLabel('pin-abcdefghij')).toBe('Projects');
            expect(disks.isPinnedRoot('pin-abcdefghij')).toBe(true);
            expect(disks.isPinnedRoot('home')).toBe(false);
            expect(disks.isPinnedRoot('drive-c')).toBe(false);
        });

        it('pins what main\'s picker answers, naming no path, and unpins', async () => {
            const disk = new FakeDisk({});
            const disks = connector(disk);
            expect(await firstValueFrom(disks.pinFolder('this-pc'))).toBeUndefined();
            disk.picks = { id: 'pin-0123456789', name: 'Team share' };
            expect(await firstValueFrom(disks.pinFolder('this-pc'))).toBe('pin-0123456789');
            expect(diskRootLabel('pin-0123456789')).toBe('Team share');

            await firstValueFrom(disks.unpinRoot('this-pc', 'pin-0123456789'));
            expect(disk.writes).toEqual(['unpin pin-0123456789']);
            expect(diskRootLabel('pin-0123456789')).toBe('Pinned folder');
        });
    });

    describe('watching a folder', () => {
        it('watches the folder by its id, emits when main says it changed, and stops when let go', async () => {
            const disk = new FakeDisk({});
            const seen: number[] = [];
            const watching = connector(disk).watchFolder(scope, 'docs').subscribe(() => seen.push(1));
            await Promise.resolve();
            expect(disk.watching.map(watch => watch.at)).toEqual(['home:docs/']);
            disk.watching[0].changed();
            disk.watching[0].changed();
            expect(seen.length).toBe(2);
            watching.unsubscribe();
            expect(disk.watching[0].stopped).toBe(true);
        });

        it('stops a watch that answers after it was let go, and watches nothing inside an archive', async () => {
            const disk = new FakeDisk({});
            const disks = connector(disk);
            disks.watchFolder(scope, '').subscribe().unsubscribe();
            await Promise.resolve();
            await Promise.resolve();
            expect(disk.watching[0].stopped).toBe(true);

            disks.watchFolder(scope, 'in/a.zip!/docs/').subscribe();
            await Promise.resolve();
            expect(disk.watching.length).toBe(1);
        });
    });

    describe('dragging out', () => {
        const row = (id: string) => ({ id, name: id, isFolder: id.endsWith('/') } as ExplorerItem);

        it('hands the rows to the OS by root and id, and says it did', () => {
            const disk = new FakeDisk({});
            expect(connector(disk).dragOut(scope, [row('docs/'), row('docs/a.txt')])).toBe(true);
            expect(disk.draggedOut).toEqual([['home:docs/', 'home:docs/a.txt']]);
        });

        it('keeps the page\'s own drag for a row inside an archive, a place itself, or nothing', () => {
            const disk = new FakeDisk({});
            const disks = connector(disk);
            expect(disks.dragOut(scope, [row('a.txt'), row('in/a.zip!/docs/b.txt')])).toBe(false);
            expect(disks.dragOut(scope, [row('')])).toBe(false);
            expect(disks.dragOut(scope, [])).toBe(false);
            expect(disk.draggedOut).toEqual([]);
            // Main would refuse these, and no drag would start at all.
            expect(disks.dragOut(scope, [row('report.')])).toBe(false);
            expect(disks.dragOut(scope, [row('old /a.txt')])).toBe(false);
            expect(disks.dragOut(scope, Array.from({ length: 1001 }, (_, i) => row(`f${i}`)))).toBe(false);
            // The archive's own file is a file on this computer.
            expect(disks.dragOut(scope, [row('in/a.zip')])).toBe(true);
        });
    });

    describe('an archive', () => {
        /** The archive's bytes as main serves a one-fetch token: a Range answered 206, none whole. */
        let served: Uint8Array;
        let ranges: (string | null)[];
        const zipped = () => makeZip([
            { name: 'docs/' },
            { name: 'docs/readme.txt', content: 'hello from the zip' },
            { name: 'docs/big.txt', content: 'x'.repeat(5000), deflate: true },
            { name: 'top.txt', content: 'top' },
        ]);

        beforeEach(() => {
            ranges = [];
            vi.spyOn(window, 'fetch').mockImplementation(async (_url, init) => {
                const range = new Headers(init?.headers).get('Range');
                ranges.push(range);
                if (!range) return new Response(served.slice(), { status: 200 });
                const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(range)!;
                const start = from === '' ? Math.max(0, served.length - Number(to)) : Number(from);
                const end = from === '' || to === '' ? served.length : Math.min(Number(to) + 1, served.length);
                return new Response(served.slice(start, end), { status: 206 });
            });
        });

        const archiveRow = (name: string): ExplorerItem => ({ id: `in/${name}`, name, isFolder: false } as ExplorerItem);

        it('opens a zip or tar as the folder of its contents; a lone .gz is left to the wrapper', () => {
            const disks = connector(new FakeDisk({}));
            expect(disks.openAsFolder(archiveRow('a.zip'))).toBe('in/a.zip!/');
            expect(disks.openAsFolder(archiveRow('a.tar.gz'))).toBe('in/a.tar.gz!/');
            expect(disks.openAsFolder(archiveRow('a.log.gz'))).toBeUndefined();
            expect(disks.openAsFolder(archiveRow('a.txt'))).toBeUndefined();
            expect(disks.openAsFolder({ id: 'in/a.zip/', name: 'a.zip', isFolder: true } as ExplorerItem)).toBeUndefined();
        });

        it('lists a zip read in place, by its tail, and asks main only for the archive itself', async () => {
            served = await zipped();
            const disk = new FakeDisk({});
            const disks = connector(disk);

            const root = await firstValueFrom(disks.listItemsPage(scope, 'in/a.zip!/'));
            expect(root.rows.map(row => [row.id, row.isFolder])).toEqual([
                ['in/a.zip!/docs/', true], ['in/a.zip!/top.txt', false]]);
            expect(root.nextToken).toBeUndefined();
            const docs = await firstValueFrom(disks.listItemsPage(scope, 'in/a.zip!/docs/'));
            expect(docs.rows.map(row => row.name).sort()).toEqual(['big.txt', 'readme.txt']);

            expect(ranges.every(range => range?.startsWith('bytes='))).toBe(true);
            expect(disk.tokens.every(([root, path, lifetime]) => root === 'home' && path === 'in/a.zip' && lifetime === 'fetch')).toBe(true);
            expect(disk.opened).toEqual([]);
        });

        it('reads the archive again once another program rewrites it', async () => {
            served = await zipped();
            const disk = new FakeDisk({ 'in/': [{ name: 'a.zip', kind: 'file', size: served.length, modified: 1 }] });
            const disks = connector(disk);
            const names = async () => (await firstValueFrom(disks.listItemsPage(scope, 'in/a.zip!/'))).rows.map(row => row.name);
            expect(await names()).toEqual(['docs', 'top.txt']);

            served = await makeZip([{ name: 'new.txt', content: 'new' }]);
            expect(await names()).toEqual(['docs', 'top.txt']);
            disk.folders['in/'] = [{ name: 'a.zip', kind: 'file', size: served.length, modified: 2 }];
            expect(await names()).toEqual(['new.txt']);
        });

        it('reads an entry, stored or deflated, for a viewer, the editor and a head', async () => {
            served = await zipped();
            const disks = connector(new FakeDisk({}));

            const stored = await firstValueFrom(disks.readFile(scope, 'in/a.zip!/docs/readme.txt'));
            expect(new TextDecoder().decode(stored.bytes)).toBe('hello from the zip');
            const big = await firstValueFrom(disks.readFile(scope, 'in/a.zip!/docs/big.txt'));
            expect(big.bytes.byteLength).toBe(5000);
            const head = await firstValueFrom(disks.readHead(scope, 'in/a.zip!/docs/readme.txt', 5));
            expect(await head.text()).toBe('hello');
            const media = await firstValueFrom(disks.mediaUrl(scope, 'in/a.zip!/top.txt'));
            expect(media.presignedLink.startsWith('blob:')).toBe(true);
            URL.revokeObjectURL(media.presignedLink);
            expect(await firstValueFrom(disks.streamingUrl(scope, 'in/a.zip!/top.txt'))).toBeUndefined();
        });

        it('finds an entry, its breadcrumb and every file under a folder of it', async () => {
            served = await zipped();
            const disks = connector(new FakeDisk({}));

            const row = await firstValueFrom(disks.item(scope, 'in/a.zip!/docs/readme.txt'));
            expect(row).toEqual(expect.objectContaining({ id: 'in/a.zip!/docs/readme.txt', name: 'readme.txt', isFolder: false }));
            expect(await firstValueFrom(disks.item(scope, 'in/a.zip!/'))).toBeUndefined();
            const chain = await firstValueFrom(disks.ancestors(scope, 'in/a.zip!/docs/'));
            expect(chain.map(item => item.name)).toEqual(['Home', 'in', 'a.zip', 'docs']);
            const walked = await lastValueFrom(disks.listPaged(scope, 'in/a.zip!/docs/').pipe(toArray()));
            expect(walked.flatMap(page => page.files.map(file => file.key)).sort())
                .toEqual(['in/a.zip!/docs/big.txt', 'in/a.zip!/docs/readme.txt']);
        });

        it('reads a tar end to end', async () => {
            served = makeTar([{ name: 'logs/', folder: true }, { name: 'logs/app.log', content: 'line one' }]);
            const disks = connector(new FakeDisk({}));

            const logs = await firstValueFrom(disks.listItems(scope, 'in/b.tar!/logs/'));
            expect(logs.rows.map(row => row.id)).toEqual(['in/b.tar!/logs/app.log']);
            const stored = await firstValueFrom(disks.readFile(scope, 'in/b.tar!/logs/app.log'));
            expect(new TextDecoder().decode(stored.bytes)).toBe('line one');
        });

        it('fails a read whose Range main did not honour, rather than read the whole file as the span', async () => {
            served = await zipped();
            vi.mocked(window.fetch).mockImplementation(async () => new Response(served.slice(), { status: 200 }));

            await expect(firstValueFrom(connector(new FakeDisk({})).listItems(scope, 'in/a.zip!/')))
                .rejects.toThrow('This file could not be read.');
        });

        it('may only be looked at: every write fails before it reaches main', async () => {
            const disk = new FakeDisk({});
            const disks = connector(disk);
            const entry = 'in/a.zip!/docs/readme.txt';
            const object: S3Object = { bucket: 'home', key: entry, size: 1, lastModified: '' };

            expect(disks.itemCapabilities({ id: entry, name: 'readme.txt', isFolder: false } as ExplorerItem))
                .toEqual(expect.objectContaining({ editText: false, rename: false, copy: false, move: false, trash: false, delete: false, write: false }));
            const refusals = [
                disks.createFolder(scope, 'in/a.zip!/docs/', 'new'),
                disks.delete(scope, entry),
                disks.deletePrefix(scope, 'in/a.zip!/docs/'),
                disks.rename(scope, entry, 'other.txt'),
                disks.moveFolder(scope, 'in/a.zip!/docs/', scope, 'out/docs/'),
                disks.moveFolder(scope, 'docs/', scope, 'in/a.zip!/docs/'),
                disks.copy(scope, object, 'home', 'out/readme.txt', false),
                disks.copy(scope, { ...object, key: 'b.txt' }, 'home', 'in/a.zip!/b.txt', false),
                disks.writeFile(scope, entry, new Blob(['x'])),
                disks.saveFromUrl(scope, entry, 'https://example.com/x'),
                disks.trashTakes(scope, [entry]),
                disks.openWithDefault(scope, entry),
                disks.readRange(scope, entry, { start: 0, end: 1 }, 1),
                disks.getProperties(scope, entry),
            ];
            for (const refusal of refusals) {
                await expect(firstValueFrom(refusal)).rejects.toBeInstanceOf(ArchiveError);
            }
            const file = new File(['x'], 'x.txt');
            await expect(firstValueFrom(disks.upload(scope,
                { key: 'in/a.zip!/x.txt', fileHandle: { file } } as never))).rejects.toBeInstanceOf(ArchiveError);
            expect(disk.writes).toEqual([]);
            expect(disk.tokens).toEqual([]);
        });

        it('shows the archive in Explorer for a file inside it', async () => {
            const disk = new FakeDisk({});
            await firstValueFrom(connector(disk).showInFolder(scope, 'in/a.zip!/docs/readme.txt'));
            expect(disk.writes).toEqual(['show home:in/a.zip']);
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

    it('refuses what it never serves', async () => {
        const disks = connector(new FakeDisk({}));
        for (const write of [disks.setProperties(), disks.share(), disks.shareBatch()] as Observable<unknown>[]) {
            await expect(firstValueFrom(write)).rejects.toBeInstanceOf(UnsupportedByConnector);
        }
    });

    describe('writing', () => {
        const row = (key: string, size = 0): S3Object => ({ bucket: 'home', key, size, lastModified: '' });

        it('makes a folder under its parent', async () => {
            const disk = new FakeDisk({});
            const made = await firstValueFrom(connector(disk).createFolder(scope, 'docs', 'new'));
            expect(disk.writes).toEqual(['mkdir home:docs/new/']);
            expect(made).toEqual(expect.objectContaining({ key: 'docs/new/', permission: 'FULL' }));
        });

        it('sends the deletes of one turn to the Recycle Bin together, and fails what it kept', async () => {
            const disk = new FakeDisk({});
            disk.trashAnswer = item => item.path === 'big.iso'
                ? { outcome: 'kept', reason: 'Too big for the Recycle Bin, or this drive has none.' }
                : { outcome: 'trashed' };
            const disks = connector(disk);
            const results = await Promise.allSettled([
                firstValueFrom(disks.delete(scope, 'a.txt')),
                firstValueFrom(disks.delete(scope, 'big.iso')),
                firstValueFrom(disks.deletePrefix(scope, 'docs')),
            ]);
            expect(disk.trashCalls).toEqual([[
                { rootId: 'home', path: 'a.txt' }, { rootId: 'home', path: 'big.iso' }, { rootId: 'home', path: 'docs/' },
            ]]);
            expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
            const kept = (results[1] as PromiseRejectedResult).reason;
            expect(kept.message).toBe('Too big for the Recycle Bin, or this drive has none.');
            expect(isUserFacing(kept)).toBe(true);
        });

        it('asks for a permanent delete in a call of its own, never mixed with the bin\'s', async () => {
            const disk = new FakeDisk({});
            const disks = connector(disk);
            await Promise.all([
                firstValueFrom(disks.deleteForGood(scope, 'a.txt')),
                firstValueFrom(disks.delete(scope, 'b.txt')),
                firstValueFrom(disks.deleteForGood(scope, 'docs/')),
            ]);
            expect(disk.trashCalls.map(items => items.map(item => item.path))).toEqual([['b.txt'], ['a.txt', 'docs/']]);
            expect(disk.trashedForGood).toEqual([false, true]);
        });

        it('stops a copy within This PC in the disk process when its subscriber leaves', async () => {
            const disk = new FakeDisk({});
            const disks = connector(disk);
            disk.copyHeld = new Promise(() => undefined);
            const to: ConnectionScope = { ...scope, rootId: 'documents' };
            const moving = disks.copy(scope, row('a.jpg'), 'documents', 'a.jpg', true, to).subscribe();
            moving.unsubscribe();
            expect(disk.copyAborted).toBe(true);
        });

        it('says a link the disk was refused is the link\'s, so the copy can read it in the page', async () => {
            const disk = new FakeDisk({});
            disk.saveUrl = async () => { throw new DiskFailure('EFETCH', 'The source answered HTTP 403.'); };
            const refused = await firstValueFrom(connector(disk).saveFromUrl(scope, 'talk.mp4', 'https://server.example/1'))
                .catch((error: Error) => error);
            expect(refused).toBeInstanceOf(SourceLinkRefused);
        });

        it('calls a delete the person chose to keep a declined one, not a failure', async () => {
            const disk = new FakeDisk({});
            disk.trashAnswer = () => ({ outcome: 'kept', reason: 'Too big for the Recycle Bin, or this drive has none.', declined: true });
            const kept = await firstValueFrom(connector(disk).delete(scope, 'big.iso')).catch((error: Error) => error) as Error;
            expect(kept).toBeInstanceOf(DeleteDeclinedError);
            expect(kept.message).toBe('Too big for the Recycle Bin, or this drive has none.');
        });

        it('asks the bin about a delete of thousands in batches, answering in order', async () => {
            const disk = new FakeDisk({});
            const asked: number[] = [];
            disk.takes = item => item.path !== 'f3.txt';
            const trashable = disk.trashable.bind(disk);
            disk.trashable = async items => { asked.push(items.length); return trashable(items); };
            const takes = await firstValueFrom(connector(disk).trashTakes(scope, Array.from({ length: 1500 }, (_, i) => `f${i}.txt`)));
            expect(asked).toEqual([1000, 500]);
            expect(takes.length).toBe(1500);
            expect(takes.filter(take => !take)).toEqual([false]);
            expect(takes[3]).toBe(false);
        });

        it('never sends a delete stopped in the turn it was asked', async () => {
            const disk = new FakeDisk({});
            const disks = connector(disk);
            const stopped = disks.delete(scope, 'a.txt').subscribe();
            const kept = firstValueFrom(disks.delete(scope, 'b.txt'));
            stopped.unsubscribe();
            await kept;
            expect(disk.trashCalls).toEqual([[{ rootId: 'home', path: 'b.txt' }]]);
        });

        it('sends a delete of thousands in batches, one after another', async () => {
            const disk = new FakeDisk({});
            const disks = connector(disk);
            let release: () => void;
            disk.trashHeld = new Promise(resolve => release = resolve);
            const all = Promise.all(Array.from({ length: 1500 }, (_, i) => firstValueFrom(disks.delete(scope, `f${i}.txt`))));
            await new Promise(resolve => setTimeout(resolve));
            expect(disk.trashCalls.map(batch => batch.length)).toEqual([1000]);
            release!();
            await all;
            expect(disk.trashCalls.map(batch => batch.length)).toEqual([1000, 500]);
            expect(disk.trashMostOpen).toBe(1);
        });

        it('keeps a move\'s folders when an upload panel closes in the middle of it', async () => {
            const disk = new FakeDisk({ '': [] });
            const disks = connector(disk);
            const to: ConnectionScope = { ...scope, rootId: 'documents' };
            disks.copiesQueued(scope, to, 'b1', [{ sourceKey: 'photos/', key: 'photos/' }, { sourceKey: 'photos/a.jpg', key: 'photos/a.jpg' }]);
            await firstValueFrom(disks.copy(scope, row('photos/'), 'documents', 'photos/', true, to));
            disks.releaseAll();
            await firstValueFrom(disks.copy(scope, row('photos/a.jpg'), 'documents', 'photos/a.jpg', true, to));
            disks.releaseBatch('b1');
            expect(disk.writes.at(-1)).toBe('removeEmptied home:photos/');
        });

        it('removes no source folder of a move whose folder could not be made', async () => {
            const disk = new FakeDisk({ '': [] });
            const disks = connector(disk);
            const to: ConnectionScope = { ...scope, rootId: 'documents' };
            disks.copiesQueued(scope, to, 'b1', [{ sourceKey: 'empty/', key: 'empty/' }]);
            disk.failMkdir = new DiskFailure('EPERM', 'Windows did not allow this.');
            await expect(firstValueFrom(disks.copy(scope, row('empty/'), 'documents', 'empty/', true, to))).rejects.toThrow();
            disks.releaseBatch('b1');
            expect(disk.writes.filter(w => w.startsWith('removeEmptied'))).toEqual([]);
        });

        it('asks main whether one root holds a place under another, by folder', async () => {
            const disk = new FakeDisk({});
            const disks = connector(disk);
            const documents: ConnectionScope = { ...scope, rootId: 'documents' };
            expect(await firstValueFrom(disks.holds(scope, 'Documents', documents, 'Backup/'))).toBe(true);
            expect(await firstValueFrom(disks.holds(scope, 'Music/', documents, 'Backup/'))).toBe(false);
            expect(disk.writes[0]).toBe('holds home:Documents/ documents:Backup/');
        });

        it('renames, and says a taken name is taken', async () => {
            const disk = new FakeDisk({});
            const disks = connector(disk);
            await firstValueFrom(disks.rename(scope, 'docs/a.txt', 'b.txt'));
            expect(disk.writes).toEqual(['rename home:docs/a.txt b.txt']);
            disk.failRename = new DiskFailure('EEXIST', 'That name is taken.');
            await expect(firstValueFrom(disks.rename(scope, 'docs/a.txt', 'c.txt'))).rejects.toBeInstanceOf(NameTakenError);
        });

        it('moves a folder whole by one rename, its ids as folders; or answers that the walk must', async () => {
            const disk = new FakeDisk({});
            const disks = connector(disk);
            const to: ConnectionScope = { ...scope, rootId: 'documents' };
            expect(await firstValueFrom(disks.moveFolder(scope, 'photos/', to, 'archive/photos/'))).toBe(true);
            disk.movesWhole = false;
            expect(await firstValueFrom(disks.moveFolder(scope, 'photos', to, 'archive/photos'))).toBe(false);
            expect(disk.writes).toEqual([
                'moveFolder home:photos/ documents:archive/photos/ moved',
                'moveFolder home:photos/ documents:archive/photos/ walk',
            ]);
        });

        it('moves within This PC, and removes the folders the batch emptied once it is done, before listing again', async () => {
            const disk = new FakeDisk({ '': [] });
            const disks = connector(disk);
            const to: ConnectionScope = { ...scope, rootId: 'documents' };
            disks.copiesQueued(scope, to, 'b1', [
                { sourceKey: 'photos/', key: 'photos/' }, { sourceKey: 'photos/sub/', key: 'photos/sub/' },
                { sourceKey: 'photos/a.jpg', key: 'photos/a.jpg' },
            ]);
            for (const key of ['photos/', 'photos/sub/', 'photos/a.jpg']) {
                await firstValueFrom(disks.copy(scope, row(key), 'documents', key, true, to));
            }
            expect(disk.writes).toEqual([
                'mkdir documents:photos/', 'mkdir documents:photos/sub/', 'move home:photos/a.jpg documents:photos/a.jpg',
            ]);
            let removed: (n: number) => void;
            disk.removing = new Promise(resolve => removed = resolve);
            disks.releaseBatch('b1');
            expect(disk.writes.at(-1)).toBe('removeEmptied home:photos/,photos/sub/');
            const listed = firstValueFrom(disks.listItemsPage(scope, ''));
            await Promise.resolve();
            expect(disk.opened).toEqual([]);
            removed!(2);
            await listed;
            expect(disk.opened).toEqual(['']);
        });

        it('removes nothing after a copy', async () => {
            const disk = new FakeDisk({});
            const disks = connector(disk);
            disks.copiesQueued(scope, scope, 'b2', [{ sourceKey: 'empty/', key: 'empty (copy)/' }]);
            await firstValueFrom(disks.copy(scope, row('empty/'), 'home', 'empty (copy)/', false, scope));
            disks.releaseBatch('b2');
            expect(disk.writes).toEqual(['mkdir home:empty (copy)/']);
        });

        it('skips a copy onto itself', async () => {
            const result = await firstValueFrom(connector(new FakeDisk({})).copy(scope, row('a.txt'), 'home', 'a.txt', false, scope));
            expect(result.skipped).toBe(true);
        });

        it('uploads a picked file by its path, and other bytes marked as downloaded', async () => {
            const disk = new FakeDisk({});
            const disks = connector(disk);
            const uploading = (key: string) => ({ batchId: 'u', storageDescriptor: scope, key, parentId: '',
                fileHandle: new FileHandle('', new File(['hi'], 'x.txt')) });
            disk.picked = 'C:\\Users\\ann\\x.txt';
            expect((await firstValueFrom(disks.upload(scope, uploading('docs/x.txt')))).status).toBe('completed');
            disk.picked = '';
            await firstValueFrom(disks.upload(scope, uploading('docs/y.txt')));
            await firstValueFrom(disks.upload(scope, uploading('docs/empty/')));
            expect(disk.writes).toEqual([
                'copyFromFile x.txt home:docs/x.txt', 'writeBlob home:docs/y.txt 2 marked', 'mkdir home:docs/empty/',
            ]);
        });

        it('saves from a link in the disk process, and makes a folder for a folder\'s entry', async () => {
            const disk = new FakeDisk({});
            const disks = connector(disk);
            const progress: number[] = [];
            expect(await firstValueFrom(disks.saveFromUrl(scope, 'in/a.bin', 'https://bucket.example/a?X-Amz-Signature=s', n => progress.push(n)))).toBe(7);
            expect(await firstValueFrom(disks.saveFromUrl(scope, 'in/sub/', ''))).toBe(0);
            await expect(firstValueFrom(disks.saveFromUrl(scope, 'in/b.bin', 'blob:app/123'))).rejects.toThrow(/http/);
            expect(disk.writes).toEqual(['saveUrl https://bucket.example/a?X-Amz-Signature=s home:in/a.bin', 'mkdir home:in/sub/']);
            expect(progress).toEqual([7]);
        });

        it('saves the editor\'s text unmarked, keeping whatever mark the file had', async () => {
            const disk = new FakeDisk({});
            const written = await firstValueFrom(connector(disk).writeFile(scope, 'notes.txt', new Blob(['abc']), 'txt'));
            expect(disk.writes).toEqual(['writeBytes home:notes.txt 3 unmarked']);
            expect(written.size).toBe(3);
        });
    });
});
