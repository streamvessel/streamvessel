import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { ConnectionScope } from '../../common/connection-scope';
import { ObjectVersion } from '../../service/dto/object-version';
import { WriteConflict } from '../../service/dto/stored-file';
import { AzureBlobClientService, AzureCredentials } from './azure-blob-client.service';
import { AzureBlobConnector } from './azure-blob.connector';
import { VersionedAccount } from './testing/versioned-account';

const scope: ConnectionScope = { connectionId: 'c1', rootId: 'logs', connector: 'azure' };

describe('AzureBlobConnector: old versions and deleted files', () => {
    let account: VersionedAccount;
    let credentials: Partial<AzureCredentials>;
    let connector: AzureBlobConnector;

    beforeEach(() => {
        account = new VersionedAccount();
        credentials = { auth: 'key', secret: 'a2V5' };
        TestBed.configureTestingModule({ providers: [AzureBlobConnector, { provide: AzureBlobClientService, useValue: {
            send: account.send,
            credentials: async () => credentials,
            blobUrl: (_: unknown, container: string, blob: string, versionId?: string) =>
                `https://acct.blob.core.windows.net/${container}/${blob}${versionId ? `?versionid=${versionId}` : ''}`,
        } }] });
        connector = TestBed.inject(AzureBlobConnector);
    });

    const historyOf = async (key: string): Promise<ObjectVersion[]> =>
        (await firstValueFrom(connector.listVersions(scope, key))).versions;
    const text = async (key: string, versionId: string) =>
        new TextDecoder().decode((await firstValueFrom(connector.readVersion(scope, { key, versionId }))).bytes);

    it('lists a file\'s versions newest first, and not those of a file whose name starts the same', async () => {
        const one = account.put('a.txt', 'one');
        const two = account.put('a.txt', 'three');
        account.put('a.txt.bak', 'other');

        expect(await historyOf('a.txt')).toEqual([
            expect.objectContaining({ versionId: two, latest: true, deleteMarker: false, size: 5, storageClass: 'Hot' }),
            expect.objectContaining({ versionId: one, latest: false, etag: '"e1"' }),
        ]);
    });

    it('reads a whole history that Azure answers in several pages, and hands it out in pages', async () => {
        account.pageSize = 400;
        // Written straight into the account: a clock of seconds has too few for so many saves.
        const old = Array.from({ length: 1500 }, (_, index) => ({
            id: `2026-12-01T10:00:00.${String(index).padStart(7, '0')}Z`, body: '', etag: '"x"', tier: 'Hot' }));
        account.blobs.set('a.txt', { current: old.pop(), old });

        const first = await firstValueFrom(connector.listVersions(scope, 'a.txt'));
        const second = await firstValueFrom(connector.listVersions(scope, 'a.txt', first.next));

        expect([first.versions.length, second.versions.length]).toEqual([1000, 500]);
        const ids = [...first.versions, ...second.versions].map(version => version.versionId);
        expect(ids).toEqual([...new Set(ids)].sort().reverse());
        expect(second.next).toBeUndefined();
    });

    it('puts a deletion without a date on top of a deleted file', async () => {
        const one = account.put('a.txt', 'one');
        account.delete('a.txt');

        const [deletion, version] = await historyOf('a.txt');
        expect(deletion).toEqual({ key: 'a.txt', versionId: 'deleted', latest: true, deleteMarker: true });
        expect(version).toEqual(expect.objectContaining({ versionId: one, latest: false }));
    });

    it('calls a file saved with versioning off "null", and reads it', async () => {
        account.versioning = false;
        account.put('a.txt', 'one');

        expect((await historyOf('a.txt')).map(version => version.versionId)).toEqual(['null']);
        expect(await text('a.txt', 'null')).toBe('one');
    });

    it('reads one version, whole, as a stream, its start and its properties', async () => {
        const versionId = account.put('a.txt', 'one')!;
        account.put('a.txt', 'two');
        const ref = { key: 'a.txt', versionId };

        expect(await text('a.txt', versionId)).toBe('one');
        expect(await new Response(await firstValueFrom(connector.versionStream(scope, ref))).text()).toBe('one');
        await firstValueFrom(connector.versionHead(scope, ref, 2));
        expect(account.requests.at(-1)).toMatchObject({ query: { versionid: versionId }, headers: { 'x-ms-range': 'bytes=0-1' } });
        expect((await firstValueFrom(connector.versionProperties(scope, ref))).metadata)
            .toContainEqual({ key: 'Version ID', value: versionId });
        // No link: the token must never leave, so the viewer reads the version here.
        expect(await firstValueFrom(connector.versionLink(scope, ref, 'media'))).toBeUndefined();
    });

    it('never shows, restores or deletes the current file for a server that ignores the version id', async () => {
        const versionId = account.put('a.txt', 'one')!;
        account.put('a.txt', 'two');
        account.ignoresVersions = true;
        const ref = { key: 'a.txt', versionId };

        await expect(text('a.txt', versionId)).rejects.toThrow('which version');
        await expect(firstValueFrom(connector.versionProperties(scope, ref))).rejects.toThrow('which version');
        await expect(firstValueFrom(connector.restoreVersion(scope, ref))).rejects.toThrow('which version');
        await expect(firstValueFrom(connector.deleteVersion(scope, ref))).rejects.toThrow('which version');
        expect(account.requests.some(request => request.method === 'DELETE' || request.method === 'PUT')).toBe(false);
    });

    it('sends nothing for an id that is not a version\'s', async () => {
        await expect(text('a.txt', 'x&comp=y')).rejects.toThrow('not the id');
        expect(account.requests).toEqual([]);
    });

    describe('restore', () => {
        it('copies the version on top in its own tier, and names what it replaced', async () => {
            const one = account.put('a.txt', 'one', 'Cool')!;
            const two = account.put('a.txt', 'two')!;

            const restored = await firstValueFrom(connector.restoreVersion(scope, { key: 'a.txt', versionId: one },
                { versionId: two, etag: '"e2"' }));

            expect(account.body('a.txt')).toBe('one');
            expect(restored).toMatchObject({ restoredFromVersionId: one, replacedVersionId: two, etag: '"e3"', size: 3 });
            expect((await historyOf('a.txt'))[0]).toMatchObject({ versionId: restored.versionId, storageClass: 'Cool' });
            expect(account.requests.find(request => request.method === 'PUT')!.headers).toMatchObject({ 'if-match': '"e2"' });
        });

        it('refuses when the file was saved since the caller looked', async () => {
            const one = account.put('a.txt', 'one')!;
            const two = account.put('a.txt', 'two')!;
            account.put('a.txt', 'three');

            await expect(firstValueFrom(connector.restoreVersion(scope, { key: 'a.txt', versionId: one }, { versionId: two })))
                .rejects.toBeInstanceOf(WriteConflict);
            expect(account.body('a.txt')).toBe('three');
        });

        it('brings back an older version of a deleted file, pinned to its deletion', async () => {
            const one = account.put('a.txt', 'one')!;
            account.put('a.txt', 'two');
            account.delete('a.txt');
            const [deletion] = await historyOf('a.txt');

            const restored = await firstValueFrom(connector.restoreVersion(scope, { key: 'a.txt', versionId: one },
                { versionId: deletion.versionId }));

            expect(account.body('a.txt')).toBe('one');
            expect(restored.replacedVersionId).toBeUndefined();
            account.put('a.txt', 'made again');
            await expect(firstValueFrom(connector.restoreVersion(scope, { key: 'a.txt', versionId: one },
                { versionId: deletion.versionId }))).rejects.toBeInstanceOf(WriteConflict);
            expect(account.body('a.txt')).toBe('made again');
        });

        it('restores a deleted file from a list read before its newest version was deleted for good', async () => {
            const one = account.put('a.txt', 'one')!;
            const two = account.put('a.txt', 'two')!;
            account.delete('a.txt');
            const [deletion] = await historyOf('a.txt');
            await firstValueFrom(connector.deleteVersion(scope, { key: 'a.txt', versionId: two }));

            await firstValueFrom(connector.restoreVersion(scope, { key: 'a.txt', versionId: one }, { versionId: deletion.versionId }));

            expect(account.body('a.txt')).toBe('one');
        });

        it('offers nothing to undo to when versioning is off, since the current file is gone for good', async () => {
            const one = account.put('a.txt', 'one')!;
            account.put('a.txt', 'two');
            account.versioning = false;
            account.put('a.txt', 'three');

            const restored = await firstValueFrom(connector.restoreVersion(scope, { key: 'a.txt', versionId: one }));
            expect(restored.versionId).toBeUndefined();
            expect(restored.replacedVersionId).toBeUndefined();
        });
    });

    describe('delete a version for good', () => {
        it('deletes that version only, and takes one already gone as done', async () => {
            const one = account.put('a.txt', 'one')!;
            const two = account.put('a.txt', 'two')!;

            await firstValueFrom(connector.deleteVersion(scope, { key: 'a.txt', versionId: one }));
            await firstValueFrom(connector.deleteVersion(scope, { key: 'a.txt', versionId: one }));

            expect((await historyOf('a.txt')).map(version => version.versionId)).toEqual([two]);
        });

        it('refuses the current file and a deletion', async () => {
            const one = account.put('a.txt', 'one')!;
            for (const versionId of [one, 'null', 'deleted']) {
                await expect(firstValueFrom(connector.deleteVersion(scope, { key: 'a.txt', versionId }))).rejects.toThrow('Only an old version');
            }
            expect(account.body('a.txt')).toBe('one');
        });

        it('says when the SAS token may not', async () => {
            const one = account.put('a.txt', 'one')!;
            account.put('a.txt', 'two');
            credentials = { auth: 'sas', secret: 'sp=rwdl&sig=x' };
            await expect(firstValueFrom(connector.deleteVersion(scope, { key: 'a.txt', versionId: one })))
                .rejects.toThrow('Delete version permission (x)');

            credentials = { auth: 'sas', secret: 'si=policy&sig=x' };
            await firstValueFrom(connector.deleteVersion(scope, { key: 'a.txt', versionId: one }));
        });
    });

    describe('Show deleted', () => {
        const rows = async (pageSize: number) => {
            account.pageSize = pageSize;
            const all: { id: string; deleted?: boolean; size?: number }[] = [];
            let token: string | undefined;
            do {
                const page = await firstValueFrom(connector.listItemsPage(scope, 'docs/', { includeDeleted: true, ...(token ? { token } : {}) }));
                all.push(...page.rows.map(({ id, deleted, size }) => ({ id, ...(deleted ? { deleted } : {}), size })));
                token = page.nextToken;
            } while (token);
            return all;
        };

        it('lists each file once, deleted ones marked, wherever Azure ends its pages', async () => {
            account.put('docs/a.txt', '1');
            account.put('docs/a.txt', '22');
            account.put('docs/b.txt', '1');
            account.put('docs/b.txt', '333');
            account.delete('docs/b.txt');
            account.put('docs/c.txt', '4444');
            account.put('docs/gone/x.txt', 'x');
            account.delete('docs/gone/x.txt');
            account.put('docs/here/x.txt', 'x');

            const expected = [
                { id: 'docs/a.txt', size: 2 },
                { id: 'docs/b.txt', deleted: true, size: 3 },
                { id: 'docs/c.txt', size: 4 },
                { id: 'docs/gone/', deleted: true },
                { id: 'docs/here/' },
            ];
            for (const pageSize of [1, 2, 3, 1000]) {
                expect((await rows(pageSize)).map(({ size, ...row }) => row.id.endsWith('/') ? row : { ...row, size })).toEqual(expected);
            }
        });

        it('brings back one file, or every deleted file of a folder, and leaves the rest', async () => {
            for (const name of ['docs/a.txt', 'docs/sub/b.txt', 'docs/sub/c.txt', 'other.txt']) {
                account.put(name, 'old');
                account.put(name, `last ${name}`);
                account.delete(name);
            }
            account.put('docs/sub/c.txt', 'made again');
            account.pageSize = 2;

            await firstValueFrom(connector.restore(scope, 'docs/a.txt'));
            expect(account.body('docs/a.txt')).toBe('last docs/a.txt');
            expect(account.body('docs/sub/b.txt')).toBeUndefined();

            await firstValueFrom(connector.restore(scope, 'docs/'));
            expect(account.body('docs/sub/b.txt')).toBe('last docs/sub/b.txt');
            expect(account.body('docs/sub/c.txt')).toBe('made again');
            expect(account.body('other.txt')).toBeUndefined();
        });

        it('names the tier only where it was a choice, and never a premium account\'s', async () => {
            const tierSent = async (tier: string, inferred: boolean) => {
                account.requests.length = 0;
                account.inferredTiers = inferred;
                account.put('a.txt', 'one', tier);
                account.delete('a.txt');
                await firstValueFrom(connector.restore(scope, 'a.txt'));
                return account.requests.find(request => request.method === 'PUT')!.headers!['x-ms-access-tier'];
            };

            expect(await tierSent('Cool', false)).toBe('Cool');
            expect(await tierSent('Hot', true)).toBeUndefined();
            expect(await tierSent('Premium', false)).toBeUndefined();
        });

        it('says when a file has no version left to bring back', async () => {
            await expect(firstValueFrom(connector.restore(scope, 'docs/a.txt'))).rejects.toThrow('no earlier version');
        });

        it('leaves a file whose newest version is archived, brings back the rest, and says so', async () => {
            for (const [name, tier] of [['docs/a.txt', 'Archive'], ['docs/b.txt', 'Hot']]) {
                account.put(name, name, tier);
                account.delete(name);
            }

            await expect(firstValueFrom(connector.restore(scope, 'docs/a.txt'))).rejects.toThrow('Archive tier');
            await expect(firstValueFrom(connector.restore(scope, 'docs/'))).rejects.toThrow('1 file stays deleted');
            expect(account.body('docs/a.txt')).toBeUndefined();
            expect(account.body('docs/b.txt')).toBe('docs/b.txt');
        });

        it('offers a deleted row only to be restored, and its history on a file', () => {
            const item = { id: 'a.txt', name: 'a.txt', parentId: '', displayPath: 'a.txt', extension: 'txt', isFolder: false };
            expect(connector.itemCapabilities({ ...item, deleted: true })).toMatchObject({ restore: true, history: true, view: false, delete: false });
            expect(connector.itemCapabilities({ ...item, deleted: true, isFolder: true })).toMatchObject({ restore: true, history: false });
            expect(connector.itemCapabilities(item)).toEqual({ restore: false });
            expect(connector.itemCapabilities({ ...item, isFolder: true })).toEqual({ restore: false, history: false });
        });
    });

    it('says an account with a hierarchical namespace keeps no versions, and that any other does not tell', async () => {
        expect(await firstValueFrom(connector.readVersioningFacts(scope)))
            .toEqual({ status: 'NOT_REPORTED', canChange: false, deletedFiles: true });

        account.hierarchical = true;
        const other = { ...scope, connectionId: 'c2' };
        expect(await firstValueFrom(connector.readVersioningFacts(other)))
            .toEqual({ status: 'NOT_SUPPORTED', canChange: false, deletedFiles: false });
        await expect(firstValueFrom(connector.listVersions(other, 'a.txt'))).rejects.toThrow('hierarchical namespace');
    });
});
