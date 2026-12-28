import { BucketVersioningStore } from '../../service/bucket-versioning-store.service';
import type { MockedObject } from 'vitest';
import { firstValueFrom, Observable, of, throwError } from 'rxjs';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { Connector } from '../../connectors/connector';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { ListPage } from '../../service/dto/list-page';
import { ConflictPromptService } from './conflict-prompt.service';
import { WRITE_EVERYTHING } from './write-plan';
import { WritePreflightService } from './write-preflight.service';
import { spyObj } from '../../../../../testing/spy-obj';

const scope: ConnectionScope = { connectionId: 'c', rootId: 'bucket' };

function row(id: string): ExplorerItem {
    const isFolder = id.endsWith('/');
    const path = id.replace(/\/$/, '');
    return {
        id, parentId: path.slice(0, path.lastIndexOf('/') + 1), name: path.slice(path.lastIndexOf('/') + 1),
        displayPath: id, isFolder, extension: '',
    };
}

/** Two pages, as the extension drains a listing: anything that keeps only the first misses `b`. */
function pages(...keys: string[]): Observable<ListPage> {
    const half = Math.ceil(keys.length / 2);
    const page = (files: string[]): ListPage => ({ files: files.map(key => ({ key, bucket: 'bucket', size: 1, lastModified: '' })) });
    return of(page(keys.slice(0, half)), page(keys.slice(half)));
}

describe('WritePreflightService', () => {
    let connector: MockedObject<Connector>;
    let prompt: MockedObject<ConflictPromptService>;
    let preflight: WritePreflightService;

    beforeEach(() => {
        connector = fakeConnector();
        prompt = spyObj<ConflictPromptService>('ConflictPromptService', ['ask']);
        preflight = new WritePreflightService(fakeRegistry(connector), prompt);
    });

    function holding(...ids: string[]): void {
        connector.listItems.mockReturnValue(of({ rows: ids.map(row) }));
    }

    describe('planUpload', () => {
        it('writes everything without asking when no name is taken, in the same tick', () => {
            holding('docs/other.txt');
            let plan: unknown;
            preflight.planUpload(scope, 'docs/', ['docs/a.txt']).subscribe(p => plan = p);

            expect(plan).toBe(WRITE_EVERYTHING);
            expect(prompt.ask).not.toHaveBeenCalled();
            expect(connector.listItems).toHaveBeenCalledTimes(1);
            expect(connector.listItems).toHaveBeenCalledWith(scope, 'docs/');
        });

        it('asks about the files the folder already holds, and counts the whole batch', async () => {
            holding('docs/a.txt', 'docs/b.txt');
            prompt.ask.mockResolvedValue(new Map([['docs/a.txt', 'replace']]));

            await firstValueFrom(preflight.planUpload(scope, 'docs/', ['docs/a.txt', 'docs/c.txt']));

            expect(prompt.ask).toHaveBeenCalledTimes(1);

            expect(prompt.ask).toHaveBeenCalledWith({
                conflicts: [{ key: 'docs/a.txt', displayName: 'a.txt', copyName: 'a (1).txt' }],
                total: 2,
                destination: 'docs',
                keepsVersions: false,
            });
        });

        it('tells the question when the bucket is already known to keep versions', async () => {
            const versioning = { cached: vi.fn(() => 'ON') } as unknown as BucketVersioningStore;
            preflight = new WritePreflightService(fakeRegistry(connector), prompt, versioning);
            holding('docs/a.txt');
            prompt.ask.mockResolvedValue(new Map([['docs/a.txt', 'replace']]));

            await firstValueFrom(preflight.planUpload(scope, 'docs/', ['docs/a.txt']));

            expect(prompt.ask).toHaveBeenCalledWith(expect.objectContaining({ keepsVersions: true }));
        });

        it('turns Skip and Keep both into a plan; Replace writes as planned', async () => {
            holding('a.txt', 'b.txt', 'c.txt', 'b (1).txt');
            prompt.ask.mockResolvedValue(new Map([['a.txt', 'skip'], ['b.txt', 'keepBoth'], ['c.txt', 'replace']] as const));

            const plan = await firstValueFrom(preflight.planUpload(scope, '', ['a.txt', 'b.txt', 'c.txt']));

            expect([...plan.skip]).toEqual(['a.txt']);
            // `b (1).txt` is taken too, so Keep both counts past it.
            expect([...plan.renames]).toEqual([['b.txt', 'b (2).txt']]);
            expect(vi.mocked(prompt.ask).mock.lastCall[0].destination).toBe('bucket');
            // The prompt names the copy the plan writes, not a guess from the name alone.
            expect(vi.mocked(prompt.ask).mock.lastCall[0].conflicts.find(c => c.key === 'b.txt').copyName).toBe('b (2).txt');
        });

        it('never gives two kept files the same new name', async () => {
            holding('x/a.txt', 'x/a (1).txt');
            prompt.ask.mockResolvedValue(new Map([['x/a.txt', 'keepBoth']]));

            // A file of the batch already claims `a (2).txt`.
            const plan = await firstValueFrom(preflight.planUpload(scope, 'x/', ['x/a.txt', 'x/a (2).txt']));

            expect(plan.renames.get('x/a.txt')).toBe('x/a (3).txt');
        });

        it('is null when the user cancels: nothing may be written', async () => {
            holding('a.txt');
            prompt.ask.mockResolvedValue(null);

            expect(await firstValueFrom(preflight.planUpload(scope, '', ['a.txt']))).toBeNull();
        });

        // Drive may be created in but not read, and an upload-only IAM policy has no List.
        it('writes everything, unasked, where the destination cannot be listed', () => {
            connector.listItems.mockReturnValue(throwError(() => new Error('AccessDenied')));
            let plan: unknown;
            preflight.planUpload(scope, '', ['a.txt']).subscribe(p => plan = p);

            expect(plan).toBe(WRITE_EVERYTHING);
            expect(prompt.ask).not.toHaveBeenCalled();
        });

        it('merges a folder that exists on both sides and asks only about the files inside it', async () => {
            holding('photos/');
            connector.listPaged.mockReturnValue(pages('photos/', 'photos/a.jpg', 'photos/2024/b.jpg'));
            prompt.ask.mockResolvedValue(new Map([['photos/2024/b.jpg', 'keepBoth']]));

            const plan = await firstValueFrom(preflight.planUpload(scope, '', ['photos/new.jpg', 'photos/2024/b.jpg']));

            expect(connector.listPaged).toHaveBeenCalledTimes(1);

            expect(connector.listPaged).toHaveBeenCalledWith(scope, 'photos/');
            expect(vi.mocked(prompt.ask).mock.lastCall[0].conflicts)
                .toEqual([{ key: 'photos/2024/b.jpg', displayName: 'photos/2024/b.jpg', copyName: 'photos/2024/b (1).jpg' }]);
            expect(plan.renames.get('photos/2024/b.jpg')).toBe('photos/2024/b (1).jpg');
        });

        it('does not read inside a folder the destination does not have', () => {
            holding('other/');
            preflight.planUpload(scope, '', ['photos/a.jpg']).subscribe();

            expect(connector.listPaged).not.toHaveBeenCalled();
        });

        it('does not count a file and a folder of the same name as a conflict', () => {
            holding('notes/');
            preflight.planUpload(scope, '', ['notes']).subscribe();

            expect(prompt.ask).not.toHaveBeenCalled();
        });
    });

    describe('on storage that ignores case', () => {
        beforeEach(() => {
            connector.capabilities.mockReturnValue({ ...connector.capabilities(), caseInsensitiveNames: true });
        });

        it('counts a file of another case as the same file', async () => {
            holding('docs/Report.txt');
            prompt.ask.mockResolvedValue(new Map([['docs/report.txt', 'skip']]));

            const plan = await firstValueFrom(preflight.planUpload(scope, 'docs/', ['docs/report.txt']));

            expect(vi.mocked(prompt.ask).mock.lastCall[0].conflicts.map(c => c.key)).toEqual(['docs/report.txt']);
            expect(plan.skip.has('docs/report.txt')).toBe(true);
        });

        it('keeps both under a name free in any case', async () => {
            holding('docs/a.txt', 'docs/A (1).txt');
            prompt.ask.mockResolvedValue(new Map([['docs/a.txt', 'keepBoth']]));

            const plan = await firstValueFrom(preflight.planUpload(scope, 'docs/', ['docs/a.txt']));

            expect(plan.renames.get('docs/a.txt')).toBe('docs/a (2).txt');
        });

        it('merges a folder of another case and checks what is in it', async () => {
            holding('to/Photos/');
            const source: ConnectionScope = { connectionId: 'c', rootId: 'other' };
            connector.listPaged.mockImplementation((sd: ConnectionScope) => sd === source
                ? pages('from/photos/a.jpg')
                : pages('to/Photos/A.jpg'));
            prompt.ask.mockResolvedValue(new Map([['to/photos/a.jpg', 'skip']]));

            const plan = await firstValueFrom(preflight.planTransfer(source, scope, 'to/', [row('from/photos/')]));

            expect(plan.skip.has('to/photos/a.jpg')).toBe(true);
            expect(plan.existing.has('photos')).toBe(true);
        });

        it('leaves names apart where the storage keeps case', async () => {
            connector.capabilities.mockReturnValue({ ...connector.capabilities(), caseInsensitiveNames: false });
            holding('docs/Report.txt');

            const plan = await firstValueFrom(preflight.planUpload(scope, 'docs/', ['docs/report.txt']));

            expect(plan).toBe(WRITE_EVERYTHING);
        });
    });

    describe('planTransfer', () => {
        const source: ConnectionScope = { connectionId: 'c', rootId: 'other' };

        it('checks a file by its own name', async () => {
            holding('to/a.txt');
            prompt.ask.mockResolvedValue(new Map([['to/a.txt', 'skip']]));

            const plan = await firstValueFrom(preflight.planTransfer(source, scope, 'to/', [row('from/a.txt')]));

            expect(plan.skip.has('to/a.txt')).toBe(true);
        });

        it('lists a merged folder on both sides, every page of each', async () => {
            holding('to/photos/');
            connector.listPaged.mockImplementation((sd: ConnectionScope, id: string) => sd === source
                ? pages('from/photos/a.jpg', 'from/photos/b.jpg')
                : pages('to/photos/x.jpg', 'to/photos/b.jpg'));
            prompt.ask.mockResolvedValue(new Map([['to/photos/b.jpg', 'replace']]));

            await firstValueFrom(preflight.planTransfer(source, scope, 'to/', [row('from/photos/')]));

            expect(connector.listPaged).toHaveBeenCalledWith(source, 'from/photos/');
            expect(connector.listPaged).toHaveBeenCalledWith(scope, 'to/photos/');
            expect(vi.mocked(prompt.ask).mock.lastCall[0]).toEqual({
                conflicts: [{ key: 'to/photos/b.jpg', displayName: 'photos/b.jpg', copyName: 'photos/b (1).jpg' }],
                total: 2,
                destination: 'to',
                keepsVersions: false,
            });
        });

        it('does not list a folder the destination does not hold', () => {
            holding();
            preflight.planTransfer(source, scope, 'to/', [row('from/photos/')]).subscribe();

            expect(connector.listPaged).not.toHaveBeenCalled();
        });

        it('reads a root, which lands loose, whatever the destination holds', async () => {
            holding('to/README.md');
            connector.listPaged.mockReturnValue(pages('README.md', 'src/a.ts'));
            prompt.ask.mockResolvedValue(new Map());
            const root: ExplorerItem = { id: '', parentId: '', name: '', displayPath: '', isFolder: true, extension: '' };

            await firstValueFrom(preflight.planTransfer(source, scope, 'to/', [root]));

            expect(vi.mocked(prompt.ask).mock.lastCall[0].conflicts)
                .toEqual([{ key: 'to/README.md', displayName: 'README.md', copyName: 'README (1).md' }]);
        });

        // The folder's contents were never read, so "1 of 1" would understate the batch.
        it('gives no total when a folder in the batch was not read', async () => {
            holding('to/a.txt');
            prompt.ask.mockResolvedValue(new Map());

            await firstValueFrom(preflight.planTransfer(source, scope, 'to/', [row('from/a.txt'), row('from/photos/')]));

            expect(vi.mocked(prompt.ask).mock.lastCall[0].total).toBeNull();
        });

        it('does not give a kept copy the name of a subfolder', async () => {
            holding('to/docs/');
            connector.listPaged.mockImplementation((sd: ConnectionScope) => sd === source
                ? pages('from/docs/notes')
                : pages('to/docs/notes', 'to/docs/notes (1)/inner.txt'));
            prompt.ask.mockResolvedValue(new Map([['to/docs/notes', 'keepBoth']]));

            const plan = await firstValueFrom(preflight.planTransfer(source, scope, 'to/', [row('from/docs/')]));

            expect(plan.renames.get('to/docs/notes')).toBe('to/docs/notes (2)');
        });

        // Drive allows two files of one name; a selection can span two folders.
        it('numbers a file whose name an earlier file of the batch took', async () => {
            holding('to/x (1).txt');
            const one: ExplorerItem = { ...row('a/x.txt'), id: 'id-1' };
            const two: ExplorerItem = { ...row('b/x.txt'), id: 'id-2' };

            const plan = await firstValueFrom(preflight.planTransfer(source, scope, 'to/', [one, two]));

            expect([...plan.itemNames]).toEqual([['id-2', 'x (2).txt']]);
            expect(prompt.ask).not.toHaveBeenCalled();
        });

        it('names the folder relative to a scoped connection', async () => {
            const scoped: ConnectionScope = { connectionId: 'c', rootId: 'bucket', rootPrefix: 'team/' };
            holding('team/docs/a.txt');
            prompt.ask.mockResolvedValue(new Map());

            await firstValueFrom(preflight.planTransfer(source, scoped, 'team/docs/', [row('from/a.txt')]));

            expect(vi.mocked(prompt.ask).mock.lastCall[0].destination).toBe('docs');
        });
    });
});
