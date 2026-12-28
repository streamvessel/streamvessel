import { NgZone } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { S3StateService } from './s3-state.service';
import { KeyValueStorage } from '../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../service/runtime/testing/fake-key-value-storage';

describe('S3StateService', () => {
    let fake: FakeKeyValueStorage;

    function createService(): S3StateService {
        TestBed.configureTestingModule({
            providers: [
                S3StateService,
                { provide: KeyValueStorage, useValue: fake },
            ]
        });
        return TestBed.inject(S3StateService);
    }

    beforeEach(() => {
        localStorage.clear();
        fake = new FakeKeyValueStorage();
    });

    afterEach(() => localStorage.clear());

    it('hydrates expanded paths, selection and scan preference from KeyValueStorage', async () => {
        fake.store.set('es2_:c1:b1', ['folder1', 'folder1/sub']);
        fake.store.set('connection', 'c1');
        fake.store.set('bucket_c1', 'b1');
        fake.store.set('scan_always_c1', true);

        const service = createService();
        await service.whenReady();

        expect(service.getAllExpandedPaths({ connectionId: 'c1', rootId: 'b1' })).toEqual(['folder1', 'folder1/sub']);
        expect(service.getCurrentConnection()).toBe('c1');
        expect(service.getCurrentBucket('c1')).toBe('b1');
        expect(service.getAlwaysContinueScan('c1')).toBe(true);
    });

    it('returns defaults when nothing is stored', async () => {
        const service = createService();
        await service.whenReady();

        expect(service.getAllExpandedPaths({ connectionId: 'c1', rootId: 'b1' })).toEqual([]);
        expect(service.getCurrentConnection()).toBeNull();
        expect(service.getCurrentBucket('c1')).toBeNull();
        expect(service.getAlwaysContinueScan('c1')).toBe(false);
    });

    it('saveConnection/saveBucket update sync reads and persist to storage', async () => {
        const service = createService();
        await service.whenReady();

        service.saveConnection('c2');
        service.saveBucket('c2', 'b2');

        expect(service.getCurrentConnection()).toBe('c2');
        expect(service.getCurrentBucket('c2')).toBe('b2');
        await Promise.resolve();
        expect(fake.store.get('connection')).toBe('c2');
        expect(fake.store.get('bucket_c2')).toBe('b2');
    });

    // The path is a multi-segment one so the slash is shown surviving the storage
    // hop. Composing a node's ancestry into that path is covered in
    // node-key.spec.ts; this file deliberately stays free of view types.
    it('saveExpandedPath / removeExpandedPath round-trip through isPathExpanded', async () => {
        const service = createService();
        await service.whenReady();
        const descriptor = { connectionId: 'c1', rootId: 'b1' };

        service.saveExpandedPath(descriptor, 'folder1/sub');
        expect(service.isPathExpanded(descriptor, 'folder1/sub')).toBe(true);
        await Promise.resolve();
        expect(fake.store.get('es2_:c1:b1')).toEqual(['folder1/sub']);

        service.removeExpandedPath(descriptor, 'folder1/sub');
        expect(service.isPathExpanded(descriptor, 'folder1/sub')).toBe(false);
        await Promise.resolve();
        expect(fake.store.get('es2_:c1:b1')).toEqual([]);
    });

    // Scoped connections forget their expanded paths once. Accepted, not migrated.
    // The stored value is an absolute address, so the scope belongs in the key: a
    // connection narrowed from the bucket root to team/ would otherwise restore — and
    // list — folders from outside the scope it now has.
    it('keys expanded paths by the scope they were saved in', async () => {
        const service = createService();
        await service.whenReady();

        service.saveExpandedPath({ connectionId: 'c1', rootId: 'b1', rootPrefix: 'team/' }, 'team/folder1/');

        await Promise.resolve();
        expect(fake.store.get('es2_:c1:b1:team/')).toEqual(['team/folder1/']);
        expect(service.getAllExpandedPaths({ connectionId: 'c1', rootId: 'b1' } as any)).toEqual([]);
    });

    // A pin, not a guard: clearConnectionState prefix-scans, so it already handles
    // both key shapes. This fails only if someone makes that scan exact-match.
    it('evicts expanded-path keys in both the old and new shapes', async () => {
        fake.store.set('es2_:c1:b1', ['x']);
        fake.store.set('es2_:c1:b1:team/', ['y']);
        const service = createService();

        await service.clearConnectionState('c1');

        expect(fake.store.has('es2_:c1:b1')).toBe(false);
        expect(fake.store.has('es2_:c1:b1:team/')).toBe(false);
    });

    // The retired key held a row's joined labels. Read as an address it lists the wrong
    // folder — on a scoped connection, one outside the connection entirely.
    it('ignores what the retired expanded-paths key holds', async () => {
        fake.store.set('es_:c1:b1', ['folder1']);
        const service = createService();
        await service.whenReady();

        expect(service.getAllExpandedPaths({ connectionId: 'c1', rootId: 'b1' })).toEqual([]);
        expect(service.isPathExpanded({ connectionId: 'c1', rootId: 'b1' }, 'folder1')).toBe(false);
    });

    // Deleting the connection is the one moment the retired entries can go, rather than
    // sitting in storage for good.
    it('evicts the retired expanded-paths key with the connection', async () => {
        fake.store.set('es_:c1:b1', ['folder1']);
        fake.store.set('es_:c2:b1', ['keep']);
        const service = createService();

        await service.clearConnectionState('c1');

        expect(fake.store.has('es_:c1:b1')).toBe(false);
        expect(fake.store.has('es_:c2:b1')).toBe(true);
    });

    it('saveAlwaysContinueScan(false) removes the key instead of writing false', async () => {
        const service = createService();
        await service.whenReady();

        service.saveAlwaysContinueScan('c1', true);
        await Promise.resolve();
        expect(fake.store.get('scan_always_c1')).toBe(true);

        service.saveAlwaysContinueScan('c1', false);
        expect(service.getAlwaysContinueScan('c1')).toBe(false);
        await Promise.resolve();
        expect(fake.store.has('scan_always_c1')).toBe(false);
    });

    it('always-continue is scoped per connectionId', async () => {
        const service = createService();
        await service.whenReady();

        service.saveAlwaysContinueScan('c1', true);

        expect(service.getAlwaysContinueScan('c1')).toBe(true);
        expect(service.getAlwaysContinueScan('c2')).toBe(false);
    });

    describe('current prefix', () => {
        const sd = { connectionId: 'c1', rootId: 'b1' };

        it('returns empty string when nothing is saved', async () => {
            const service = createService();
            await service.whenReady();

            expect(service.getCurrentPrefix(sd)).toBe('');
        });

        it('persists and reads back the prefix, scoped per connection+bucket', async () => {
            const service = createService();
            await service.whenReady();

            service.saveCurrentPrefix(sd, 'recordings/2026-05');

            expect(service.getCurrentPrefix(sd)).toBe('recordings/2026-05');
            expect(service.getCurrentPrefix({ connectionId: 'c1', rootId: 'other' })).toBe('');
            expect(service.getCurrentPrefix({ connectionId: 'c2', rootId: 'b1' })).toBe('');
            await Promise.resolve();
            expect(fake.store.get('current_prefix_c1:b1')).toBe('recordings/2026-05');
        });

        it('hydrates a saved prefix from storage', async () => {
            fake.store.set('current_prefix_c1:b1', 'recordings/2026-05');

            const service = createService();
            await service.whenReady();

            expect(service.getCurrentPrefix(sd)).toBe('recordings/2026-05');
        });
    });

    describe('active view', () => {
        // Null rather than a view: the default depends on the screen, and choosing one here
        // would settle it for every caller regardless of what they are running on.
        it('reports no choice when nothing is saved', async () => {
            const service = createService();
            await service.whenReady();

            expect(service.getActiveView()).toBeNull();
        });



        it('persists and reads back the active view', async () => {
            const service = createService();
            await service.whenReady();

            service.saveActiveView('explorer');

            expect(service.getActiveView()).toBe('explorer');
            await Promise.resolve();
            expect(fake.store.get('explorer_view')).toBe('explorer');
        });

        for (const view of ['tree-table', 'explorer'] as const) {
            it(`hydrates a saved ${view} choice from storage`, async () => {
                fake.store.set('explorer_view', view);

                const service = createService();
                await service.whenReady();

                expect(service.getActiveView()).toBe(view);
            });
        }

        it('reports no choice for an unrecognized stored value', async () => {
            fake.store.set('explorer_view', 'bogus');

            const service = createService();
            await service.whenReady();

            expect(service.getActiveView()).toBeNull();
        });
    });

    describe('hydration resilience', () => {
        it('whenReady resolves and the service stays usable when hydration reads fail', async () => {
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            fake.getAllWithPrefix = () => Promise.reject(new Error('storage gone'));

            const service = createService();

            await expect(service.whenReady()).resolves.not.toThrow();
            expect(errorSpy).toHaveBeenCalled();
            expect(service.getCurrentConnection()).toBeNull();
            expect(service.getAllExpandedPaths({ connectionId: 'c1', rootId: 'b1' })).toEqual([]);

            service.saveConnection('c1');
            expect(service.getCurrentConnection()).toBe('c1');
        });

        it('logs instead of rejecting when a fire-and-forget persist fails', async () => {
            const service = createService();
            await service.whenReady();
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            fake.set = () => Promise.reject(new Error('storage unavailable'));

            service.saveConnection('c1');

            expect(service.getCurrentConnection()).toBe('c1');
            await Promise.resolve();
            expect(errorSpy).toHaveBeenCalled();
        });

        it('buffers external changes arriving during hydration and applies them after', async () => {
            let resolveExpanded: (value: Record<string, unknown>) => void;
            fake.getAllWithPrefix = () => new Promise(resolve => resolveExpanded = resolve);

            const service = createService();
            fake.changes$.next({ key: 'connection', value: 'c-live' });
            resolveExpanded!({});
            await service.whenReady();

            expect(service.getCurrentConnection()).toBe('c-live');
        });
    });

    describe('legacy localStorage sweep', () => {
        it('deletes abandoned legacy keys without importing them, leaving foreign keys alone', async () => {
            localStorage.setItem('es2_:c1:b1', JSON.stringify(['folder1']));
            // Written before the key was versioned, and before this storage moved.
            localStorage.setItem('es_:c1:b1', JSON.stringify(['folder1']));
            localStorage.setItem('connection', 'c1');
            localStorage.setItem('bucket_c1', 'b1');
            localStorage.setItem('scan_always_c1', 'true');
            localStorage.setItem('savedRequestPath', '/unrelated');

            const service = createService();
            await service.whenReady();

            // State deliberately starts fresh — nothing migrated.
            expect(service.getCurrentConnection()).toBeNull();
            expect(fake.store.size).toBe(0);

            expect(localStorage.getItem('es2_:c1:b1')).toBeNull();
            expect(localStorage.getItem('es_:c1:b1')).toBeNull();
            expect(localStorage.getItem('connection')).toBeNull();
            expect(localStorage.getItem('bucket_c1')).toBeNull();
            expect(localStorage.getItem('scan_always_c1')).toBeNull();
            expect(localStorage.getItem('savedRequestPath')).toBe('/unrelated');
        });
    });

    it('carries a scoped connection expansions across a re-key', async () => {
        const service = createService();
        await service.whenReady();
        const scoped = { connectionId: 'c1', rootId: 'b1', rootPrefix: 'team/' } as any;
        service.saveExpandedPath(scoped, 'team/folder1/');
        await Promise.resolve();

        await service.copyConnectionState('c1', 'c2');

        expect(service.getAllExpandedPaths({ ...scoped, connectionId: 'c2' }))
            .toEqual(['team/folder1/']);
    });

    describe('cross-context change propagation', () => {
        it('applies external writes to the snapshot', async () => {
            const service = createService();
            await service.whenReady();

            fake.changes$.next({ key: 'es2_:c1:b1', value: ['folder-from-other-tab'] });
            fake.changes$.next({ key: 'connection', value: 'c9' });
            fake.changes$.next({ key: 'bucket_c1', value: 'b7' });

            expect(service.getAllExpandedPaths({ connectionId: 'c1', rootId: 'b1' })).toEqual(['folder-from-other-tab']);
            expect(service.getCurrentConnection()).toBe('c9');
            expect(service.getCurrentBucket('c1')).toBe('b7');
        });

        it('applies external removals to the snapshot', async () => {
            fake.store.set('scan_always_c1', true);
            fake.store.set('connection', 'c1');

            const service = createService();
            await service.whenReady();

            fake.changes$.next({ key: 'scan_always_c1', value: undefined });
            fake.changes$.next({ key: 'connection', value: undefined });

            expect(service.getAlwaysContinueScan('c1')).toBe(false);
            expect(service.getCurrentConnection()).toBeNull();
        });

        it('converges under own-write echoes as produced by the extension adapter', async () => {
            fake = new FakeKeyValueStorage(true);

            const service = createService();
            await service.whenReady();

            service.saveConnection('c1');
            service.saveConnection('c2');
            service.saveExpandedPath({ connectionId: 'c1', rootId: 'b1' }, 'x');
            service.saveExpandedPath({ connectionId: 'c1', rootId: 'b1' }, 'y');

            await Promise.resolve();
            expect(service.getCurrentConnection()).toBe('c2');
            expect(service.getAllExpandedPaths({ connectionId: 'c1', rootId: 'b1' })).toEqual(['x', 'y']);
            expect(fake.store.get('es2_:c1:b1')).toEqual(['x', 'y']);
        });

        it('does not clobber an expansion another context saved after hydration', async () => {
            fake.store.set('es2_:c1:b1', ['a']);

            const service = createService();
            await service.whenReady();

            // Another tab appends 'b' and this context learns of it via the
            // change stream; a subsequent local save must build on ['a', 'b'].
            fake.changes$.next({ key: 'es2_:c1:b1', value: ['a', 'b'] });
            service.saveExpandedPath({ connectionId: 'c1', rootId: 'b1' }, 'c');

            await Promise.resolve();
            expect(fake.store.get('es2_:c1:b1')).toEqual(['a', 'b', 'c']);
        });
    });

    describe('workspace', () => {
        it('round-trips a workspace', async () => {
            const service = createService();
            await service.whenReady();

            service.saveWorkspace({ panes: [{ connectionId: 'c1', rootId: 'b1', permission: null, prefix: 'invoices/' }], focusedIndex: 0 });

            expect(service.getWorkspace()).toEqual({
                panes: [{ connectionId: 'c1', rootId: 'b1', permission: null, prefix: 'invoices/' }],
                focusedIndex: 0,
            });
        });

        it('has no workspace before one is saved', async () => {
            const service = createService();
            await service.whenReady();

            expect(service.getWorkspace()).toBeNull();
        });

        // isManagedKey gates hydrate(), so an unregistered key survives the session in the
        // snapshot and then vanishes on reload — silently, with no error anywhere.
        it('keeps the workspace across a rehydrate', async () => {
            const first = createService();
            await first.whenReady();
            first.saveWorkspace({ panes: [{ connectionId: 'c1', rootId: 'b1', permission: null }], focusedIndex: 0 });

            const second = new S3StateService(fake, TestBed.inject(NgZone));
            await second.whenReady();

            expect(second.getWorkspace()?.panes.length).toBe(1);
        });

        it('drops a deleted connection from the workspace', async () => {
            const service = createService();
            await service.whenReady();
            service.saveWorkspace({
                panes: [{ connectionId: 'c1', rootId: 'b1', permission: null }, { connectionId: 'c2', rootId: 'b2', permission: null }],
                focusedIndex: 1,
            });

            await service.clearConnectionState('c1');

            expect(service.getWorkspace()).toEqual({
                panes: [{ connectionId: 'c2', rootId: 'b2', permission: null }],
                focusedIndex: 0,
            });
        });

        // A share granted again keeps its id; until revived, every save drops its panes.
        it('saves a cleared connection\'s panes again once it is revived', async () => {
            const service = createService();
            await service.whenReady();
            await service.clearConnectionState('c1');
            const workspace = { panes: [{ connectionId: 'c1', rootId: 'b1', permission: null }], focusedIndex: 0 };

            service.saveWorkspace(workspace);
            expect(service.getWorkspace()).toBeNull();

            expect(service.reviveConnection('c1')).toBe(true);
            expect(service.reviveConnection('c1')).toBe(false);
            service.saveWorkspace(workspace);
            expect(service.getWorkspace()).toEqual(workspace);
        });

        it('keeps focus on its connection when an earlier pane is dropped', async () => {
            const service = createService();
            await service.whenReady();
            service.saveWorkspace({
                panes: [
                    { connectionId: 'c1', rootId: 'b1', permission: null },
                    { connectionId: 'c2', rootId: 'b2', permission: null },
                    { connectionId: 'c3', rootId: 'b3', permission: null },
                ],
                focusedIndex: 1,
            });

            await service.clearConnectionState('c1');

            const saved = service.getWorkspace();
            expect(saved.panes.map(pane => pane.connectionId)).toEqual(['c2', 'c3']);
            expect(saved.panes[saved.focusedIndex].connectionId).toBe('c2');
        });

        // Nothing validates focusedIndex on write, so a stored one can point past the array.
        it('re-bounds a stored focusedIndex that is out of range', async () => {
            const service = createService();
            await service.whenReady();
            service.saveWorkspace({
                panes: [
                    { connectionId: 'c1', rootId: 'b1', permission: null },
                    { connectionId: 'c2', rootId: 'b2', permission: null },
                ],
                focusedIndex: 5,
            });

            await service.clearConnectionState('c1');

            const saved = service.getWorkspace();
            expect(saved.panes.map(pane => pane.connectionId)).toEqual(['c2']);
            expect(saved.focusedIndex).toBe(0);
        });

        // A NaN index is written back unnoticed, and hydrate() then drops the whole workspace.
        it('re-bounds a stored focusedIndex that is not a number', async () => {
            const service = createService();
            await service.whenReady();
            service.saveWorkspace({
                panes: [
                    { connectionId: 'c1', rootId: 'b1', permission: null },
                    { connectionId: 'c2', rootId: 'b2', permission: null },
                ],
                focusedIndex: 'x' as unknown as number,
            });

            await service.clearConnectionState('c1');

            expect(service.getWorkspace().focusedIndex).toBe(0);
        });

        it('removes the workspace when its last pane belonged to the deleted connection', async () => {
            const service = createService();
            await service.whenReady();
            service.saveWorkspace({ panes: [{ connectionId: 'c1', rootId: 'b1', permission: null }], focusedIndex: 0 });

            await service.clearConnectionState('c1');

            expect(service.getWorkspace()).toBeNull();
        });

        // ExplorerPanesService outlives the explorer route, so it offers the deleted pane
        // back the next time the shell re-mounts and a surviving selector emits.
        it('refuses a later write that names a deleted connection', async () => {
            const service = createService();
            await service.whenReady();
            await service.clearConnectionState('c1');

            service.saveWorkspace({
                panes: [
                    { connectionId: 'c1', rootId: 'b1', permission: null },
                    { connectionId: 'c2', rootId: 'b2', permission: null },
                ],
                focusedIndex: 0,
            });

            expect(service.getWorkspace()).toEqual({
                panes: [{ connectionId: 'c2', rootId: 'b2', permission: null }],
                focusedIndex: 0,
            });
        });

        it('keeps focus on its pane when a later write is pruned', async () => {
            const service = createService();
            await service.whenReady();
            await service.clearConnectionState('c1');

            service.saveWorkspace({
                panes: [
                    { connectionId: 'c1', rootId: 'b1', permission: null },
                    { connectionId: 'c2', rootId: 'b2', permission: null },
                ],
                focusedIndex: 1,
            });

            const saved = service.getWorkspace();
            expect(saved.panes.map(pane => pane.connectionId)).toEqual(['c2']);
            expect(saved.focusedIndex).toBe(0);
        });

        it('removes the workspace when a later write names only deleted connections', async () => {
            const service = createService();
            await service.whenReady();
            service.saveWorkspace({ panes: [{ connectionId: 'c2', rootId: 'b2', permission: null }], focusedIndex: 0 });
            await service.clearConnectionState('c1');

            service.saveWorkspace({ panes: [{ connectionId: 'c1', rootId: 'b1', permission: null }], focusedIndex: 0 });

            expect(service.getWorkspace()).toBeNull();
            await Promise.resolve();
            expect(fake.store.has('explorer_workspace')).toBe(false);
        });
    });

    describe('clearConnectionState', () => {
        it('removes only the deleted connection state', async () => {
            fake.store.set('es2_:c1:b1', ['folder1']);
            fake.store.set('es2_:c1:b2:team/', ['x']);
            fake.store.set('bucket_c1', 'b1');
            fake.store.set('scan_always_c1', true);
            fake.store.set('connection', 'c1');
            fake.store.set('current_prefix_c1:b1', 'recordings/');
            fake.store.set('es2_:c2:b1', ['keep']);
            fake.store.set('bucket_c2', 'b1');
            fake.store.set('scan_always_c2', true);
            fake.store.set('current_prefix_c2:b1', 'keep/');

            const service = createService();
            await service.whenReady();
            await service.clearConnectionState('c1');

            expect(fake.store.has('es2_:c1:b1')).toBe(false);
            expect(fake.store.has('es2_:c1:b2:team/')).toBe(false);
            expect(fake.store.has('bucket_c1')).toBe(false);
            expect(fake.store.has('scan_always_c1')).toBe(false);
            expect(fake.store.has('connection')).toBe(false);
            expect(fake.store.has('current_prefix_c1:b1')).toBe(false);
            expect(fake.store.get('es2_:c2:b1')).toEqual(['keep']);
            expect(fake.store.get('bucket_c2')).toBe('b1');
            expect(fake.store.get('scan_always_c2')).toBe(true);
            expect(fake.store.get('current_prefix_c2:b1')).toBe('keep/');

            expect(service.getAllExpandedPaths({ connectionId: 'c1', rootId: 'b1' })).toEqual([]);
            expect(service.getCurrentConnection()).toBeNull();
            expect(service.getCurrentBucket('c1')).toBeNull();
            expect(service.getAlwaysContinueScan('c1')).toBe(false);
            expect(service.getCurrentPrefix({ connectionId: 'c1', rootId: 'b1' })).toBe('');
        });

        it('keeps the current-connection pointer when it references another connection', async () => {
            fake.store.set('connection', 'c2');
            fake.store.set('bucket_c1', 'b1');

            const service = createService();
            await service.whenReady();
            await service.clearConnectionState('c1');

            expect(fake.store.get('connection')).toBe('c2');
            expect(service.getCurrentConnection()).toBe('c2');
        });

        it('resolves and logs instead of rejecting when storage removal fails', async () => {
            fake.store.set('bucket_c1', 'b1');

            const service = createService();
            await service.whenReady();
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            fake.remove = () => Promise.reject(new Error('storage unavailable'));

            await expect(service.clearConnectionState('c1')).resolves.not.toThrow();
            expect(errorSpy).toHaveBeenCalled();
            expect(service.getCurrentBucket('c1')).toBeNull();
        });

        it('also evicts storage keys the snapshot never saw (hydration-race orphans)', async () => {
            const service = createService();
            await service.whenReady();
            // Simulates another context writing after this one hydrated,
            // without the change event having been applied here.
            fake.store.set('es2_:c1:b1', ['orphan']);

            await service.clearConnectionState('c1');

            expect(fake.store.has('es2_:c1:b1')).toBe(false);
        });

        // The workspace read is an unchecked cast, and it sits between the snapshot
        // deletes and the storage removals.
        it('still evicts the connection keys when the stored workspace is corrupt', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            fake.store.set('explorer_workspace', { panes: 'nope', focusedIndex: 0 });
            fake.store.set('bucket_c1', 'b1');
            fake.store.set('es2_:c1:b1', ['folder1']);

            const service = createService();
            await service.whenReady();

            await expect(service.clearConnectionState('c1')).resolves.not.toThrow();
            expect(fake.store.has('bucket_c1')).toBe(false);
            expect(fake.store.has('es2_:c1:b1')).toBe(false);
        });

        // A pane list can be an array and still be corrupt, which the prune walks into.
        it('still evicts the connection keys when a stored pane is null', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            fake.store.set('explorer_workspace', { panes: [null], focusedIndex: 0 });
            fake.store.set('bucket_c1', 'b1');
            fake.store.set('es2_:c1:b1', ['folder1']);

            const service = createService();
            await service.whenReady();

            await expect(service.clearConnectionState('c1')).resolves.not.toThrow();
            expect(fake.store.has('bucket_c1')).toBe(false);
            expect(fake.store.has('es2_:c1:b1')).toBe(false);
        });

        it('does not treat a connectionId as a prefix of another (c1 vs c10)', async () => {
            fake.store.set('es2_:c10:b1', ['keep']);
            fake.store.set('bucket_c10', 'b1');
            fake.store.set('scan_always_c10', true);

            const service = createService();
            await service.whenReady();
            await service.clearConnectionState('c1');

            expect(fake.store.get('es2_:c10:b1')).toEqual(['keep']);
            expect(fake.store.get('bucket_c10')).toBe('b1');
            expect(fake.store.get('scan_always_c10')).toBe(true);
        });
    });

    describe('copyConnectionState', () => {

        async function seeded(pointsAt = 'c1'): Promise<S3StateService> {
            fake.store.set('es2_:c1:b1', ['one', 'one/two']);
            fake.store.set('current_prefix_c1:b1', 'one/');
            fake.store.set('bucket_c1', 'b1');
            fake.store.set('scan_always_c1', true);
            fake.store.set('connection', pointsAt);
            fake.store.set('explorer_workspace', { panes: [{ id: 'p1', connectionId: 'c1', rootId: 'b1' }], focusedIndex: 0 });
            const service = createService();
            await service.whenReady();
            return service;
        }

        it('moves every per-bucket key onto the new id', async () => {
            const service = await seeded();

            await service.copyConnectionState('c1', 'c2');

            expect(fake.store.get('es2_:c2:b1')).toEqual(['one', 'one/two']);
            expect(fake.store.get('current_prefix_c2:b1')).toBe('one/');
            expect(fake.store.get('bucket_c2')).toBe('b1');
            expect(fake.store.get('scan_always_c2')).toBe(true);
        });

        it('moves the workspace panes', async () => {
            const service = await seeded();

            await service.copyConnectionState('c1', 'c2');

            const workspace = fake.store.get('explorer_workspace') as any;
            expect(workspace.panes[0].connectionId).toBe('c2');
        });

        // The clear unions a live scan for exactly this reason: another tab may have written a
        // key this context never saw. A copy that misses it moves less than the delete removes.
        it('moves a key this context never saw', async () => {
            const service = await seeded();
            fake.store.set('es2_:c1:b9', ['written', 'elsewhere']);

            await service.copyConnectionState('c1', 'c2');

            expect(fake.store.get('es2_:c2:b9')).toEqual(['written', 'elsewhere']);
        });

        // Writing storage alone leaves the snapshot naming the old connection, so the clear
        // that follows adds the pointer to its own removals and deletes what was just written.
        it('keeps the current-connection pointer through the delete that follows', async () => {
            const service = await seeded();

            await service.copyConnectionState('c1', 'c2');
            await service.clearConnectionState('c1');

            expect(service.getCurrentConnection()).toBe('c2');
            expect(fake.store.get('connection')).toBe('c2');
        });

        it('leaves the pointer alone when it names a different connection', async () => {
            const service = await seeded('other');

            await service.copyConnectionState('c1', 'c2');

            expect(fake.store.get('connection')).toBe('other');
        });

        it('rejects when a write fails, so the caller does not go on to delete', async () => {
            const service = await seeded();
            vi.spyOn(fake, 'set').mockRejectedValue(new Error('quota'));

            await expect(service.copyConnectionState('c1', 'c2')).rejects.toThrow();
        });
    });

    describe('repointFolder', () => {
        const sd = { connectionId: 'c1', rootId: 'b1' };

        it('moves saved folders at or under the old prefix, and the saved current folder', async () => {
            const service = createService();
            await service.whenReady();
            service.saveExpandedPath(sd, 'a/old/');
            service.saveExpandedPath(sd, 'a/old/sub/');
            service.saveExpandedPath(sd, 'a/older/');
            service.saveCurrentPrefix(sd, 'a/old/sub/');

            service.repointFolder(sd, 'a/old/', 'a/new/');

            expect(service.getAllExpandedPaths(sd)).toEqual(['a/new/', 'a/new/sub/', 'a/older/']);
            expect(service.getCurrentPrefix(sd)).toBe('a/new/sub/');
        });

        it('keeps one entry when the new folder was already saved as open', async () => {
            const service = createService();
            await service.whenReady();
            service.saveExpandedPath(sd, 'a/new/');
            service.saveExpandedPath(sd, 'a/old/');

            service.repointFolder(sd, 'a/old/', 'a/new/');

            expect(service.getAllExpandedPaths(sd)).toEqual(['a/new/']);
        });

        it('leaves folders elsewhere alone', async () => {
            const service = createService();
            await service.whenReady();
            service.saveExpandedPath(sd, 'b/');
            service.saveCurrentPrefix(sd, 'b/');

            service.repointFolder(sd, 'a/old/', 'a/new/');

            expect(service.getAllExpandedPaths(sd)).toEqual(['b/']);
            expect(service.getCurrentPrefix(sd)).toBe('b/');
        });
    });
});
