import type { Mock } from 'vitest';
import { ExplorerPanesService } from './explorer-panes.service';
import { AnalyticsService } from '../../../service/analytics.service';
import { PersistedWorkspace, S3StateService } from './s3-state.service';
import { spyObj } from '../../../../testing/spy-obj';

describe('ExplorerPanesService', () => {
    let svc: ExplorerPanesService;
    // hydrate() catches, so a fallback pane is indistinguishable from a restored one on
    // shape alone. The log is the only thing that separates them.
    let consoleError: Mock;

    const sd = (connectionId: string, rootId: string) => ({ connectionId, rootId }) as any;

    function stateWith(workspace: PersistedWorkspace | null): S3StateService {
        return {
            whenReady: () => Promise.resolve(),
            getWorkspace: () => workspace,
            saveWorkspace: vi.fn(),
        } as unknown as S3StateService;
    }

    function makePanes(state = stateWith(null), analytics: AnalyticsService = spyObj<AnalyticsService>('AnalyticsService', ['trackPaneAdded', 'trackPaneRemoved'])): ExplorerPanesService {
        return new ExplorerPanesService(state, analytics);
    }

    beforeEach(async () => {
        consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        svc = makePanes();
        await svc.whenHydrated;
        expect(consoleError).not.toHaveBeenCalled();
        svc.setMaxPanes(4);
    });

    it('starts with exactly one focused pane', () => {
        expect(svc.panes.length).toBe(1);
        expect(svc.focusedId).toBe(svc.panes[0].id);
    });

    it('refuses to remove the last pane', () => {
        svc.remove(svc.panes[0].id);

        expect(svc.panes.length).toBe(1);
    });

    it('add() clones the focused pane bucket and focuses the new pane', () => {
        svc.setDescriptor(svc.panes[0].id, sd('c1', 'b1'));

        svc.add();

        expect(svc.panes.length).toBe(2);
        expect(svc.panes[1].storageDescriptor).toEqual(sd('c1', 'b1'));
        expect(svc.focusedId).toBe(svc.panes[1].id);
    });

    it('focuses the left neighbour when the focused pane is removed', () => {
        svc.add();
        const removed = svc.focusedId;

        svc.remove(removed);

        expect(svc.panes.length).toBe(1);
        expect(svc.focusedId).toBe(svc.panes[0].id);
        expect(svc.focusedId).not.toBe(removed);
    });

    it('caps add() at maxPanes', () => {
        svc.setMaxPanes(2);

        svc.add();
        svc.add();

        expect(svc.panes.length).toBe(2);
    });

    it('renders only up to maxPanes, keeping the rest in state', () => {
        svc.setMaxPanes(3);
        svc.add();
        svc.add();

        svc.setMaxPanes(2);

        expect(svc.panes.length).toBe(3);
        expect(svc.renderedPanes.length).toBe(2);
    });

    // Dropping rootPrefix listed the bucket root of a connection scoped away from it.
    it('clones the whole descriptor, scope included', () => {
        const scoped = { connectionId: 'c1', rootId: 'b1', rootPrefix: 'team/a/' } as any;
        svc.setDescriptor(svc.panes[0].id, scoped);
        svc.setMaxPanes(4);

        svc.add();

        expect(svc.panes[1].storageDescriptor).toEqual(scoped);
    });

    it('moves focus onto a rendered pane when the cap hides the focused one', () => {
        svc.setMaxPanes(3);
        svc.add();
        svc.add();
        expect(svc.focusedId).toBe(svc.panes[2].id);

        svc.setMaxPanes(2);

        expect(svc.focusedId).toBe(svc.panes[1].id);
    });

    it('leaves focus alone when the focused pane is still rendered', () => {
        svc.add();
        const focused = svc.focusedId;

        svc.setMaxPanes(2);

        expect(svc.focusedId).toBe(focused);
    });

    it('remembers a folder against the pane', () => {
        const id = svc.panes[0].id;
        svc.setDescriptor(id, sd('c1', 'b1'));

        svc.setPrefix(id, 'invoices/2026/');

        expect(svc.panes[0].prefix).toBe('invoices/2026/');
    });

    // A folder belongs to the storage it was opened in.
    it('drops the folder when the pane moves to other storage', () => {
        const id = svc.panes[0].id;
        svc.setDescriptor(id, sd('c1', 'b1'));
        svc.setPrefix(id, 'invoices/2026/');

        svc.setDescriptor(id, sd('c1', 'b2'));

        expect(svc.panes[0].prefix).toBeUndefined();
    });

    it('keeps the folder when the descriptor is rewritten with the same storage', () => {
        const id = svc.panes[0].id;
        svc.setDescriptor(id, sd('c1', 'b1'));
        svc.setPrefix(id, 'invoices/2026/');

        svc.setDescriptor(id, sd('c1', 'b1'));

        expect(svc.panes[0].prefix).toBe('invoices/2026/');
    });

    it('gives a new pane the folder it was cloned from', () => {
        const id = svc.panes[0].id;
        svc.setDescriptor(id, sd('c1', 'b1'));
        svc.setPrefix(id, 'invoices/2026/');
        svc.setMaxPanes(4);

        svc.add();

        expect(svc.panes[1].prefix).toBe('invoices/2026/');
    });

    it('drops the folder when only the scope changes', () => {
        const id = svc.panes[0].id;
        svc.setDescriptor(id, { connectionId: 'c1', rootId: 'b1', rootPrefix: 'team/a/' } as any);
        svc.setPrefix(id, 'invoices/');

        svc.setDescriptor(id, { connectionId: 'c1', rootId: 'b1', rootPrefix: 'team/b/' } as any);

        expect(svc.panes[0].prefix).toBeUndefined();
    });

    it('forgetConnection() empties every pane on the connection and leaves the others', () => {
        svc.setDescriptor(svc.panes[0].id, sd('gone', 'b1'));
        svc.setPrefix(svc.panes[0].id, 'docs/');
        svc.add();
        svc.add();
        svc.setDescriptor(svc.panes[2].id, sd('kept', 'b2'));
        expect(svc.connectionIds()).toEqual(['gone', 'kept']);

        expect(svc.forgetConnection('gone')).toBe(true);

        expect(svc.panes.map(pane => pane.storageDescriptor)).toEqual([null, null, sd('kept', 'b2')]);
        expect(svc.panes[0].prefix).toBeUndefined();
        expect(svc.connectionIds()).toEqual(['kept']);
        expect(svc.forgetConnection('gone')).toBe(false);
        expect(svc.forgetConnection('never-open')).toBe(false);
    });

    it('announces the connection it forgot, so a selector still showing it can drop it', () => {
        const announced: string[] = [];
        svc.connectionForgotten$.subscribe(id => announced.push(id));
        svc.setDescriptor(svc.panes[0].id, sd('gone', 'b'));

        svc.forgetConnection('gone');
        svc.forgetConnection('gone');

        expect(announced).toEqual(['gone']);
    });

    it('reviveConnection() writes the workspace back only when saving it had been blocked', () => {
        const state = stateWith(null);
        (state as any).reviveConnection = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
        const service = makePanes(state);
        service.setDescriptor(service.panes[0].id, sd('back', 'b'));
        (state.saveWorkspace as Mock).mockClear();

        service.reviveConnection('back');
        service.reviveConnection('back');

        expect(state.saveWorkspace).toHaveBeenCalledTimes(1);
    });

    // The write matters as much as the list: without it the next load restores the
    // very panes the user was told were discarded.
    it('replaceWith() drops every pane for one on the routed connection', async () => {
        const state = stateWith(null);
        const service = makePanes(state);
        await service.whenHydrated;
        service.setMaxPanes(4);
        service.setDescriptor(service.panes[0].id, sd('c1', 'b1'));
        service.add();

        service.replaceWith('c9');

        expect(service.panes.length).toBe(1);
        expect(service.panes[0].storageDescriptor?.connectionId).toBe('c9');
        expect(service.focusedId).toBe(service.panes[0].id);
        expect(state.saveWorkspace).toHaveBeenCalledWith({
            panes: [{ connectionId: 'c9', rootId: '' }],
            focusedIndex: 0,
        });
    });

    // A log agent's folder: opened from outside the explorer, at a known root and folder.
    it('openAt() replaces every pane with one at the folder, and writes it', async () => {
        const state = stateWith(null);
        const service = makePanes(state);
        await service.whenHydrated;
        service.setMaxPanes(4);
        service.setDescriptor(service.panes[0].id, sd('c1', 'b1'));
        service.add();

        service.openAt({ connectionId: 'c9', rootId: 'logs', rootPrefix: 'team/' }, 'team/agents/ag1/');

        expect(service.panes.length).toBe(1);
        expect(service.panes[0].storageDescriptor).toEqual({ connectionId: 'c9', rootId: 'logs', rootPrefix: 'team/' });
        expect(service.panes[0].prefix).toBe('team/agents/ag1/');
        expect(service.focusedId).toBe(service.panes[0].id);
        expect(state.saveWorkspace).toHaveBeenCalledWith({
            panes: [{ connectionId: 'c9', rootId: 'logs', rootPrefix: 'team/', permission: null, prefix: 'team/agents/ag1/' }],
            focusedIndex: 0,
        });
    });

    // The assistant's links: a place shown beside the panes keeps the others.
    it('showAt() shows a place in the focused pane, keeping the others and its size', async () => {
        svc.setDescriptor(svc.panes[0].id, sd('c1', 'b1'));
        svc.add();
        svc.setWeights([{ id: svc.panes[1].id, weight: 2 }]);
        const first = svc.panes[0];

        svc.showAt({ connectionId: 'c9', rootId: 'media' }, 'reports/', false, { id: 'reports/', view: false });

        expect(svc.panes.length).toBe(2);
        expect(svc.panes[0]).toBe(first);
        expect(svc.panes[1].storageDescriptor).toEqual({ connectionId: 'c9', rootId: 'media' });
        expect(svc.panes[1].prefix).toBe('reports/');
        expect(svc.panes[1].weight).toBe(2);
        expect(svc.focusedId).toBe(svc.panes[1].id);
    });

    // The pane on screen moves itself: a new id would make the shell rebuild it.
    it('showAt() on the focused pane\'s own storage keeps the pane and hands it a reveal', async () => {
        svc.setDescriptor(svc.panes[0].id, { connectionId: 'c9', rootId: 'media', permission: 'FULL' } as any);
        svc.setPrefix(svc.panes[0].id, 'old/');
        const pane = svc.panes[0];
        const reveals: unknown[] = [];
        svc.reveal$.subscribe(reveal => reveals.push(reveal));

        svc.showAt({ connectionId: 'c9', rootId: 'media' }, 'reports/', false, { id: 'reports/q1.pdf', view: true });

        expect(svc.panes[0]).toBe(pane);
        expect(svc.focusedId).toBe(pane.id);
        expect(reveals[reveals.length - 1]).toEqual({
            paneId: pane.id, scope: { connectionId: 'c9', rootId: 'media' }, id: 'reports/q1.pdf', view: true, at: expect.any(Number),
        });
    });

    it('showAt() on another storage draws the pane afresh, and the reveal waits for it', async () => {
        svc.setDescriptor(svc.panes[0].id, sd('c1', 'b1'));
        const before = svc.panes[0].id;
        let reveal: any = null;
        svc.reveal$.subscribe(r => reveal = r);

        svc.showAt({ connectionId: 'c9', rootId: 'media' }, 'reports/', false, { id: 'reports/', view: false });

        expect(svc.panes[0].id).not.toBe(before);
        expect(svc.panes[0].prefix).toBe('reports/');
        expect(reveal.paneId).toBe(svc.panes[0].id);
    });

    it('a reveal is taken once, and an open of the whole workspace drops one not taken', () => {
        svc.setDescriptor(svc.panes[0].id, sd('c9', 'media'));
        let reveal: any = null;
        svc.reveal$.subscribe(r => reveal = r);
        svc.showAt(sd('c9', 'media'), 'a/', false, { id: 'a/b.txt', view: false });
        const asked = reveal;

        svc.takeReveal({ ...asked });
        expect(reveal).toBe(asked);
        svc.takeReveal(asked);
        expect(reveal).toBeNull();

        svc.showAt(sd('c9', 'media'), 'a/', false, { id: 'a/b.txt', view: false });
        svc.openAt(sd('c1', 'b1'));
        expect(reveal).toBeNull();
    });

    it('showAt() in a new pane adds one, and replaces the focused one at the cap', () => {
        svc.setDescriptor(svc.panes[0].id, sd('c1', 'b1'));
        svc.showAt({ connectionId: 'c9', rootId: 'media' }, 'a/', true, { id: 'a/', view: false });
        expect(svc.panes.map(pane => pane.prefix)).toEqual([undefined, 'a/']);
        expect(svc.focusedId).toBe(svc.panes[1].id);

        svc.setMaxPanes(2);
        svc.showAt({ connectionId: 'c9', rootId: 'logs' }, 'b/', true, { id: 'b/', view: false });
        expect(svc.panes.map(pane => pane.prefix)).toEqual([undefined, 'b/']);
    });

    it('reports a pane opened and closed', async () => {
        const analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackPaneAdded', 'trackPaneRemoved']);
        const service = makePanes(stateWith(null), analytics);
        await service.whenHydrated;
        service.setMaxPanes(4);

        service.add();
        expect(analytics.trackPaneAdded).toHaveBeenCalledWith(2);

        service.remove(service.panes[1].id);
        expect(analytics.trackPaneRemoved).toHaveBeenCalledWith(1);
    });

    it('reports nothing when the add is refused', async () => {
        const analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackPaneAdded', 'trackPaneRemoved']);
        const service = makePanes(stateWith(null), analytics);
        await service.whenHydrated;

        service.add();

        expect(analytics.trackPaneAdded).not.toHaveBeenCalled();
    });

    describe('focus across a width cap', () => {
        it('hands focus back to the pane the cap displaced', async () => {
            const service = makePanes(stateWith({
                panes: [
                    { connectionId: 'a', rootId: 'one', permission: null },
                    { connectionId: 'b', rootId: 'two', permission: null },
                ],
                focusedIndex: 1,
            }));
            await service.whenHydrated;
            service.setMaxPanes(2);
            const second = service.panes[1].id;
            expect(service.focusedId).toBe(second);

            service.setMaxPanes(1);
            expect(service.focusedId, 'capped').toBe(service.panes[0].id);

            service.setMaxPanes(2);
            expect(service.focusedId, 'cap lifted').toBe(second);
        });

        // A resize gives back what a resize took, but never overrules the user.
        it('leaves a deliberate pick alone when the cap lifts', async () => {
            const service = makePanes(stateWith({
                panes: [
                    { connectionId: 'a', rootId: 'one', permission: null },
                    { connectionId: 'b', rootId: 'two', permission: null },
                ],
                focusedIndex: 1,
            }));
            await service.whenHydrated;
            service.setMaxPanes(2);
            service.setMaxPanes(1);
            const first = service.panes[0].id;
            service.focus(first);

            service.setMaxPanes(2);

            expect(service.focusedId).toBe(first);
        });

        // Memory hands focus back when the cap lifts, but a cold start reads storage.
        // Writing the pane the cap moved focus to would reopen on the wrong one.
        it('writes the displaced pane as the focus while capped', async () => {
            const state = stateWith({
                panes: [
                    { connectionId: 'a', rootId: 'one', permission: null },
                    { connectionId: 'b', rootId: 'two', permission: null },
                ],
                focusedIndex: 1,
            });
            const service = makePanes(state);
            await service.whenHydrated;
            service.setMaxPanes(2);
            service.setMaxPanes(1);

            service.setPrefix(service.panes[0].id, 'moved/');

            expect(vi.mocked((state.saveWorkspace as Mock)).mock.lastCall[0].focusedIndex).toBe(1);
        });

        // The cap only hides a pane; closing one while it is hidden really does end it,
        // so the memory of it must go too.
        it('does not hand focus back to a pane that was closed while capped', async () => {
            const service = makePanes(stateWith({
                panes: [
                    { connectionId: 'a', rootId: 'one', permission: null },
                    { connectionId: 'b', rootId: 'two', permission: null },
                ],
                focusedIndex: 1,
            }));
            await service.whenHydrated;
            service.setMaxPanes(2);
            const second = service.panes[1].id;
            service.setMaxPanes(1);

            service.remove(second);
            service.setMaxPanes(2);

            expect(service.panes.map(pane => pane.id)).not.toContain(second);
            expect(service.panes.map(pane => pane.id)).toContain(service.focusedId);
        });
    });

    describe('hydration', () => {
        const stored = (connectionId: string, rootId: string, prefix?: string) => ({ connectionId, rootId, permission: null, ...(prefix !== undefined ? { prefix } : {}) });

        it('starts with one pane when nothing is stored', async () => {
            const service = makePanes();
            await service.whenHydrated;

            expect(service.panes.length).toBe(1);
            expect(service.panes[0].storageDescriptor).toBeNull();
            expect(consoleError).not.toHaveBeenCalled();
        });

        it('restores every pane and the focused one', async () => {
            const service = makePanes(stateWith({ panes: [stored('c1', 'b1', 'invoices/'), stored('c2', 'b2')], focusedIndex: 1 }));
            await service.whenHydrated;

            expect(service.panes.length).toBe(2);
            expect(service.panes[0].storageDescriptor).toEqual(expect.objectContaining({ connectionId: 'c1', rootId: 'b1' }));
            expect(service.panes[0].prefix).toBe('invoices/');
            expect(new Set(service.panes.map(pane => pane.id)).size).toBe(2);
            expect(service.focusedId).toBe(service.panes[1].id);
        });

        it('restores the connector and the scope', async () => {
            const scoped = {
                connectionId: 'c1', connector: 'drive', rootId: 'b1', rootPrefix: 'team/a/', permission: null, canManageAccess: true,
            } as const;
            const service = makePanes(stateWith({ panes: [scoped], focusedIndex: 0 }));
            await service.whenHydrated;

            expect(service.panes[0].storageDescriptor).toEqual(expect.objectContaining({
                connector: 'drive', rootPrefix: 'team/a/', canManageAccess: true,
            }));
        });

        // The descriptor assertions are what separate a clamp from the catch below:
        // an out-of-range index throws, and the fallback also lands on a pane 0.
        it('clamps a focused index past the end', async () => {
            const service = makePanes(stateWith({ panes: [stored('c1', 'b1')], focusedIndex: 7 }));
            await service.whenHydrated;

            expect(service.panes.length).toBe(1);
            expect(service.panes[0].storageDescriptor).toEqual(expect.objectContaining({ connectionId: 'c1', rootId: 'b1' }));
            expect(service.focusedId).toBe(service.panes[0].id);
        });

        it('clamps a negative focused index', async () => {
            const service = makePanes(stateWith({ panes: [stored('c1', 'b1'), stored('c2', 'b2')], focusedIndex: -1 }));
            await service.whenHydrated;

            expect(service.panes.length).toBe(2);
            expect(service.panes[0].storageDescriptor).toEqual(expect.objectContaining({ connectionId: 'c1', rootId: 'b1' }));
            expect(service.focusedId).toBe(service.panes[0].id);
        });

        // The shell holds the pane row closed until whenHydrated settles, so a rejection
        // here leaves the explorer blank on every load.
        it('falls back to one pane on a corrupt workspace, and still resolves', async () => {
            const service = makePanes(stateWith({ panes: { nope: true }, focusedIndex: 0 } as unknown as PersistedWorkspace));

            await expect(service.whenHydrated).resolves.not.toThrow();
            expect(service.panes.length).toBe(1);
            expect(service.panes[0].storageDescriptor).toBeNull();
            expect(consoleError).toHaveBeenCalled();
        });

        it('treats an empty pane list as no workspace', async () => {
            const service = makePanes(stateWith({ panes: [], focusedIndex: 0 }));
            await service.whenHydrated;

            expect(service.panes.length).toBe(1);
            expect(service.panes[0].storageDescriptor).toBeNull();
            expect(consoleError).not.toHaveBeenCalled();
        });

        // The service outlives the shell, so an open can land while hydration is still
        // suspended, and the restore would then overwrite the connection just opened.
        it('keeps an explicit open made before hydration settles', async () => {
            let ready!: () => void;
            const state = {
                whenReady: () => new Promise<void>(resolve => ready = resolve),
                getWorkspace: () => ({ panes: [stored('c1', 'b1'), stored('c2', 'b2')], focusedIndex: 1 }),
                saveWorkspace: vi.fn(),
            } as unknown as S3StateService;
            const service = makePanes(state);

            service.replaceWith('c9');
            ready();
            await service.whenHydrated;

            expect(service.panes.length).toBe(1);
            expect(service.panes[0].storageDescriptor?.connectionId).toBe('c9');
            expect(service.focusedId).toBe(service.panes[0].id);
        });

        it('restores an unrestricted pane as unrestricted', async () => {
            const service = makePanes(stateWith({ panes: [stored('c1', 'b1')], focusedIndex: 0 }));
            await service.whenHydrated;

            // Without the first reading, the fallback pane's null descriptor satisfies the second.
            expect(service.panes[0].storageDescriptor?.connectionId).toBe('c1');
            expect(service.panes[0].storageDescriptor?.permission).toBeUndefined();
        });

        it('restores a pane with no stored permission as read-only', async () => {
            const service = makePanes(stateWith({ panes: [{ connectionId: 'c1', rootId: 'b1' }], focusedIndex: 0 }));
            await service.whenHydrated;

            expect(service.panes[0].storageDescriptor?.permission).toBe('READ');
        });

        it('restores the stored permission level', async () => {
            const service = makePanes(stateWith({ panes: [{ connectionId: 'c1', rootId: 'b1', permission: 'WRITE' }], focusedIndex: 0 }));
            await service.whenHydrated;

            expect(service.panes[0].storageDescriptor?.permission).toBe('WRITE');
        });
    });

    describe('rewriteConnectionId', () => {

        it('re-points a pane and keeps the folder it is sitting in', async () => {
            const state = stateWith({
                panes: [{ connectionId: 'c1', rootId: 'b1', prefix: 'reports/2026/' }],
                focusedIndex: 0,
            } as PersistedWorkspace);
            const panes = makePanes(state);
            await panes.whenHydrated;

            panes.rewriteConnectionId('c1', 'c2');

            expect(panes.panes[0].storageDescriptor.connectionId).toBe('c2');
            expect(panes.panes[0].prefix).toBe('reports/2026/');
        });

        it('leaves panes on other connections alone', async () => {
            const state = stateWith({
                panes: [{ connectionId: 'c1', rootId: 'b1' }, { connectionId: 'other', rootId: 'b2' }],
                focusedIndex: 0,
            } as PersistedWorkspace);
            const panes = makePanes(state);
            await panes.whenHydrated;

            panes.rewriteConnectionId('c1', 'c2');

            expect(panes.panes.map(pane => pane.storageDescriptor.connectionId)).toEqual(['c2', 'other']);
        });

        // The state copy owns the stored key and has already written it. Persisting here would
        // let this list, which may be staler, overwrite a durable copy.
        it('writes nothing to storage', async () => {
            const state = stateWith({ panes: [{ connectionId: 'c1', rootId: 'b1' }], focusedIndex: 0 } as PersistedWorkspace);
            const panes = makePanes(state);
            await panes.whenHydrated;

            panes.rewriteConnectionId('c1', 'c2');

            expect(state.saveWorkspace).not.toHaveBeenCalled();
        });
    });

    describe('persistence', () => {
        it('writes the workspace when a pane changes storage', async () => {
            const state = stateWith(null);
            const service = makePanes(state);
            await service.whenHydrated;

            service.setDescriptor(service.panes[0].id, { connectionId: 'c1', rootId: 'b1' } as any);

            expect(state.saveWorkspace).toHaveBeenCalledWith({
                panes: [{ connectionId: 'c1', rootId: 'b1', permission: null }],
                focusedIndex: 0,
            });
        });

        it('writes the connector, the scope and the permission level', async () => {
            const state = stateWith(null);
            const service = makePanes(state);
            await service.whenHydrated;

            service.setDescriptor(service.panes[0].id, {
                connectionId: 'c1', connector: 'drive', rootId: 'b1', rootPrefix: 'team/a/', permission: 'READ', canManageAccess: true,
            } as any);

            expect(state.saveWorkspace).toHaveBeenCalledWith({
                panes: [{ connectionId: 'c1', connector: 'drive', rootId: 'b1', rootPrefix: 'team/a/', permission: 'READ', canManageAccess: true }],
                focusedIndex: 0,
            });
        });

        it('writes the workspace when a pane navigates', async () => {
            const state = stateWith(null);
            const service = makePanes(state);
            await service.whenHydrated;
            service.setDescriptor(service.panes[0].id, { connectionId: 'c1', rootId: 'b1' } as any);
            (state.saveWorkspace as Mock).mockClear();

            service.setPrefix(service.panes[0].id, 'invoices/');

            expect(state.saveWorkspace).toHaveBeenCalledWith({
                panes: [{ connectionId: 'c1', rootId: 'b1', permission: null, prefix: 'invoices/' }],
                focusedIndex: 0,
            });
        });

        it('writes the workspace when a pane opens', async () => {
            const state = stateWith(null);
            const service = makePanes(state);
            await service.whenHydrated;
            service.setMaxPanes(4);
            service.setDescriptor(service.panes[0].id, { connectionId: 'c1', rootId: 'b1' } as any);
            (state.saveWorkspace as Mock).mockClear();

            service.add();

            expect(state.saveWorkspace).toHaveBeenCalledTimes(1);
            expect(state.saveWorkspace).toHaveBeenCalledWith(expect.objectContaining({ focusedIndex: 1 }));
        });

        it('writes the workspace when a pane closes', async () => {
            const state = stateWith(null);
            const service = makePanes(state);
            await service.whenHydrated;
            service.setMaxPanes(4);
            service.setDescriptor(service.panes[0].id, { connectionId: 'c1', rootId: 'b1' } as any);
            service.add();
            (state.saveWorkspace as Mock).mockClear();

            service.remove(service.panes[1].id);

            expect(state.saveWorkspace).toHaveBeenCalledTimes(1);
            expect(state.saveWorkspace).toHaveBeenCalledWith({
                panes: [{ connectionId: 'c1', rootId: 'b1', permission: null }],
                focusedIndex: 0,
            });
        });

        it('writes the workspace when a pane takes focus', async () => {
            const state = stateWith(null);
            const service = makePanes(state);
            await service.whenHydrated;
            service.setMaxPanes(4);
            service.setDescriptor(service.panes[0].id, { connectionId: 'c1', rootId: 'b1' } as any);
            service.add();
            service.focus(service.panes[0].id);
            (state.saveWorkspace as Mock).mockClear();

            service.focus(service.panes[1].id);

            expect(state.saveWorkspace).toHaveBeenCalledTimes(1);
            expect(state.saveWorkspace).toHaveBeenCalledWith(expect.objectContaining({ focusedIndex: 1 }));
        });

        // The index addresses the panes that were written, and an unresolved pane is not one.
        it('numbers the focused index against the panes it writes', async () => {
            const state = stateWith(null);
            const service = makePanes(state);
            await service.whenHydrated;
            service.setMaxPanes(4);
            service.add();

            service.setDescriptor(service.panes[1].id, { connectionId: 'c1', rootId: 'b1' } as any);

            expect(state.saveWorkspace).toHaveBeenCalledWith(expect.objectContaining({ focusedIndex: 0 }));
        });

        it('writes nothing while no pane has resolved a connection', async () => {
            const state = stateWith(null);
            const service = makePanes(state);
            await service.whenHydrated;

            service.setMaxPanes(4);
            service.add();

            expect(state.saveWorkspace).not.toHaveBeenCalled();
        });

        // The cap is a property of the window, not of the workspace.
        it('does not write when only the cap changes', async () => {
            const state = stateWith(null);
            const service = makePanes(state);
            await service.whenHydrated;
            service.setDescriptor(service.panes[0].id, { connectionId: 'c1', rootId: 'b1' } as any);
            (state.saveWorkspace as Mock).mockClear();

            service.setMaxPanes(3);

            expect(state.saveWorkspace).not.toHaveBeenCalled();
        });

        // null reads back as unrestricted, and a pane with no root has measured nothing.
        it('writes no permission for a pane that has no root yet', async () => {
            const state = stateWith(null);
            const service = makePanes(state);
            await service.whenHydrated;

            service.replaceWith('c9');

            const written = vi.mocked((state.saveWorkspace as Mock)).mock.lastCall[0] as PersistedWorkspace;
            expect('permission' in written.panes[0]).toBe(false);

            const reloaded = makePanes(stateWith(JSON.parse(JSON.stringify(written))));
            await reloaded.whenHydrated;
            expect(reloaded.panes[0].storageDescriptor.permission).toBe('READ');
        });

        // Serialisation drops undefined-valued keys, which the in-memory double cannot show.
        it('keeps an unrestricted pane unrestricted across a serialisation round trip', async () => {
            const state = stateWith(null);
            const service = makePanes(state);
            await service.whenHydrated;
            service.setDescriptor(service.panes[0].id, { connectionId: 'c1', rootId: 'b1' } as any);

            const written = vi.mocked((state.saveWorkspace as Mock)).mock.lastCall[0];
            const reloaded = makePanes(stateWith(JSON.parse(JSON.stringify(written))));
            await reloaded.whenHydrated;

            expect(reloaded.panes[0].storageDescriptor?.permission).toBeUndefined();
        });
    });

    describe('the folder pane size', () => {
        it('survives a round trip through the stored workspace', async () => {
            const state = stateWith({
                panes: [{ connectionId: 'a', rootId: 'one', permission: null, folderPaneSize: 12 }],
                focusedIndex: 0,
            });
            const service = makePanes(state);
            await service.whenHydrated;

            expect(service.panes[0].folderPaneSize).toBe(12);
        });

        it('writes a new size back to the workspace', async () => {
            const state = stateWith({
                panes: [{ connectionId: 'a', rootId: 'one', permission: null }],
                focusedIndex: 0,
            });
            const service = makePanes(state);
            await service.whenHydrated;

            service.setFolderPaneSize(service.panes[0].id, 9);

            expect(vi.mocked((state.saveWorkspace as Mock)).mock.lastCall[0].panes[0].folderPaneSize)
                .toBe(9);
        });

        // Absent is not zero: a pane saved before this existed must open at the default,
        // not shut.
        it('leaves the field off a pane that never had one', async () => {
            const state = stateWith({
                panes: [{ connectionId: 'a', rootId: 'one', permission: null }],
                focusedIndex: 0,
            });
            const service = makePanes(state);
            await service.whenHydrated;

            service.focus(service.panes[0].id);

            const saved = vi.mocked((state.saveWorkspace as Mock)).mock.lastCall[0];
            expect('folderPaneSize' in saved.panes[0]).toBe(false);
        });
    });

    describe('pane weights', () => {
        function twoPaneState() {
            return stateWith({
                panes: [
                    { connectionId: 'a', rootId: 'one', permission: null },
                    { connectionId: 'b', rootId: 'two', permission: null },
                ],
                focusedIndex: 0,
            });
        }

        it('stores a weight against each pane', async () => {
            const service = makePanes(twoPaneState());
            await service.whenHydrated;

            service.setWeights([
                { id: service.panes[0].id, weight: 1.4 },
                { id: service.panes[1].id, weight: 0.6 },
            ]);

            expect(service.panes.map(p => p.weight)).toEqual([1.4, 0.6]);
        });

        // A drag fires a move event per pixel; writing storage on each one is what
        // the uncommitted form exists to avoid.
        it('does not persist until the drag is committed', async () => {
            const state = twoPaneState();
            const service = makePanes(state);
            await service.whenHydrated;
            const save = state.saveWorkspace as Mock;
            save.mockClear();

            service.setWeights([{ id: service.panes[0].id, weight: 1.2 }], false);
            expect(save).not.toHaveBeenCalled();

            service.setWeights([{ id: service.panes[0].id, weight: 1.2 }], true);
            expect(vi.mocked(save).mock.lastCall[0].panes[0].weight).toBe(1.2);
        });
    });

    describe('the room a new pane takes', () => {
        it('is what the shell measured, and the folder pane keeps its width', () => {
            svc.roomForNewPane = () => ({ weights: [0.8, 1.2], narrowed: 2 });

            svc.add();

            expect(svc.panes.map(p => p.weight)).toEqual([0.8, 1.2]);
            expect(svc.panes[0].folderPaneSize).toBe(56);
            expect(svc.panes[1].folderPaneSize).toBeUndefined();
        });

        it('is given back to the folder pane once one pane is left', () => {
            svc.roomForNewPane = () => ({ weights: [0.8, 1.2], narrowed: 2 });
            svc.add();

            svc.remove(svc.panes[1].id);

            expect(svc.panes[0].folderPaneSize).toBe(28);
        });

        it('is given back to the pane before a closed one, however many stay', () => {
            svc.roomForNewPane = () => ({ weights: [0.8, 1.2], narrowed: 2 });
            svc.add();
            svc.roomForNewPane = () => ({ weights: [0.8, 1, 1.2], narrowed: 3 });
            svc.add();
            expect(svc.panes.map(p => p.folderPaneSize)).toEqual([56, 84, undefined]);

            svc.remove(svc.panes[2].id);

            expect(svc.panes.map(p => p.folderPaneSize)).toEqual([56, 28]);
        });

        it('leaves a folder pane the user resized since as they set it', () => {
            svc.roomForNewPane = () => ({ weights: [0.8, 1.2], narrowed: 2 });
            svc.add();
            svc.setFolderPaneSize(svc.panes[0].id, 40);

            svc.remove(svc.panes[1].id);

            expect(svc.panes[0].folderPaneSize).toBe(40);
        });

        it('is an equal share where there is none to spare', () => {
            svc.add();
            expect(svc.panes.map(p => p.weight)).toEqual([undefined, undefined]);

            svc.setWeights([{ id: svc.panes[0].id, weight: 1.5 }, { id: svc.panes[1].id, weight: 0.9 }]);
            svc.add();
            expect(svc.panes[2].weight).toBeCloseTo(1.2, 5);
        });
    });
});
