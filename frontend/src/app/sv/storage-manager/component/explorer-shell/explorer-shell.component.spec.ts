import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import type { MockedObject } from 'vitest';
import { Location } from '@angular/common';
import { DestroyRef, ElementRef, NgZone, TemplateRef } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Observable, Subject, of } from 'rxjs';
import { AssistantSheet } from '../../../assistant/assistant-sheet.service';
import { ExplorerShellComponent } from './explorer-shell.component';
import { PersistedWorkspace, S3StateService } from '../../service/s3-state.service';
import { ExplorerView } from '../file-explorer/file-explorer-types';
import { AnalyticsService } from '../../../../service/analytics.service';
import { LayoutService } from '../../../../layout/service/app.layout.service';
import { ExplorerPanesService, MIN_PANE_WIDTH } from '../../service/explorer-panes.service';
import { ExplorerToolbarSlotRegistry } from '../../service/explorer-toolbar-slot-registry.service';
import { spyObj } from '../../../../../testing/spy-obj';

// Wide enough for two panes at MIN_PANE_WIDTH, which is what the cap divides.
const TWO_PANE_WIDTH = 1280;

describe('ExplorerShellComponent', () => {
    let component: ExplorerShellComponent;
    let state: MockedObject<S3StateService>;
    const activeViews = new Subject<ExplorerView>();
    let analytics: MockedObject<AnalyticsService>;
    let location: MockedObject<Location>;
    let router: MockedObject<Router>;
    let panes: ExplorerPanesService;
    let registry: ExplorerToolbarSlotRegistry;
    // The route the query-only strip has to navigate relative to.
    let activatedRoute: ActivatedRoute;
    // Stands in for the teardown Angular runs on the injected DestroyRef.
    let destroyCallbacks: (() => void)[];

    const destroy = (): void => destroyCallbacks.splice(0).forEach(fn => fn());

    const buildComponent = (opts: {
        isNarrow?: boolean;
        isNarrow$?: Observable<boolean>;
        isPhone?: boolean;
        openQueryId?: string | null;
        rowWidth?: number | null;
        hostWidth?: number;
        workspace?: PersistedWorkspace | null;
        livePanes?: ExplorerPanesService;
    } = {}): ExplorerShellComponent => {
        const { isNarrow = false, isNarrow$, isPhone = false, openQueryId = null, rowWidth = TWO_PANE_WIDTH, hostWidth = 0, workspace = null, livePanes } = opts;
        state.getWorkspace.mockReturnValue(workspace);
        // livePanes stands in for the SvModule provider outliving a shell that was destroyed.
        panes = livePanes ?? new ExplorerPanesService(state, analytics);
        registry = new ExplorerToolbarSlotRegistry();
        // No paramMap: the shell must not read one, and a stub without it says so. The
        // key is checked, so a shell reading some other param reads nothing.
        activatedRoute = {
            snapshot: { queryParamMap: { get: (key: string) => key === 'open' ? openQueryId : null } },
        } as unknown as ActivatedRoute;
        const built = new ExplorerShellComponent(state, analytics, { isNarrow$: isNarrow$ ?? of(isNarrow), isPhone } as unknown as LayoutService, activatedRoute, router, location, panes, registry, 
        // A hand-built component has no host in the document, so the boot-time seed
        // measures nothing by default and leaves the width below to stand.
        { nativeElement: { getBoundingClientRect: () => ({ width: hostWidth }) } } as ElementRef<HTMLElement>, { run: (fn: () => unknown) => fn() } as NgZone, { onDestroy: (fn: () => void) => { destroyCallbacks.push(fn); return () => { }; } } as DestroyRef,
            { shown: () => false } as unknown as ServerFeatures, new AssistantSheet(location));
        // Stands in for the ResizeObserver, which never runs on a hand-built component.
        (built as any).rowWidth = rowWidth;
        return built;
    };

    // A macrotask drains every pending microtask, so nothing here counts links in the
    // promise chain the strip navigation hangs off.
    const flush = (): Promise<void> => new Promise<void>(resolve => setTimeout(resolve));

    // The cap follows the rendered view, and the view is only known once hydration
    // settles — so anything that adds a pane has to wait for it.
    const ready = async (c: ExplorerShellComponent): Promise<void> => {
        c.ngOnInit();
        await state.whenReady();
        await panes.whenHydrated;
        // A consumed ?open= opens the pane row behind the strip navigation.
        await flush();
    };

    beforeEach(() => {
        destroyCallbacks = [];
        state = spyObj<S3StateService>('S3StateService', ['getActiveView', 'saveActiveView', 'whenReady', 'getWorkspace', 'saveWorkspace'], { activeView$: activeViews });
        state.getActiveView.mockReturnValue('explorer');
        state.whenReady.mockReturnValue(Promise.resolve());
        state.getWorkspace.mockReturnValue(null);
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackExplorerViewSelected', 'trackPaneAdded', 'trackPaneRemoved']);
        location = spyObj<Location>('Location', ['replaceState', 'getState', 'subscribe', 'go', 'path', 'back']);
        router = spyObj<Router>('Router', ['navigate']);
        router.navigate.mockReturnValue(Promise.resolve(true));
        component = buildComponent();
    });

    // S3StateService reads only return persisted values once hydration from the
    // KeyValueStorage seam has completed. Reading in ngOnInit without awaiting
    // whenReady() leaves the field's starting value in place and loses whichever
    // view the user saved, on every reload.
    it('waits for state hydration before reading the persisted view', async () => {
        let hydrate: () => void;
        state.whenReady.mockReturnValue(new Promise<void>(resolve => hydrate = resolve));
        state.getActiveView.mockReturnValue('explorer');

        component.ngOnInit();
        // Still the field's starting value: nothing has been read yet.
        expect(component.activeView).toBe('tree-table');

        // Hydration lands and the persisted choice becomes readable.
        hydrate!();
        await Promise.resolve();

        expect(component.activeView).toBe('explorer');
    });


    // The stored choice is what someone picked; null is someone who never did, and the
    // screen -- not the window -- is what decides for them.
    it('opens a first-time user on the Explorer', async () => {
        state.getActiveView.mockReturnValue(null);
        component = buildComponent();

        await ready(component);

        expect(component.activeView).toBe('explorer');
    });

    // A phone reports a wide viewport when the user asks for the desktop site, so the
    // window width cannot be what settles this.
    it('opens a first-time user on a phone on the tree-table', async () => {
        state.getActiveView.mockReturnValue(null);
        component = buildComponent({ isPhone: true });

        await ready(component);

        expect(component.activeView).toBe('tree-table');
    });

    it('leaves a stored tree-table choice alone off a phone', async () => {
        state.getActiveView.mockReturnValue('tree-table');
        component = buildComponent();

        await ready(component);

        expect(component.activeView).toBe('tree-table');
    });

    it('persists and propagates a view change', () => {
        component.onViewChange('tree-table');
        expect(state.saveActiveView).toHaveBeenCalledWith('tree-table');
        expect(analytics.trackExplorerViewSelected).toHaveBeenCalledWith('tree-table');
    });

    // FolderOpener saves the Explorer view to show a folder: a shell already up follows it.
    it('follows a view saved elsewhere, without saving or counting it again', async () => {
        state.getActiveView.mockReturnValue('tree-table');
        component = buildComponent();
        await ready(component);

        activeViews.next('explorer');

        expect(component.renderedView).toBe('explorer');
        expect(state.saveActiveView).not.toHaveBeenCalled();
        expect(analytics.trackExplorerViewSelected).not.toHaveBeenCalled();
    });

    describe('hydration gate', () => {
        it('leaves the workspace alone when the route carries no connection', async () => {
            await ready(component);

            expect(panes.panes.length).toBe(1);
            expect(panes.panes[0].storageDescriptor).toBeNull();
        });

        it('withholds the pane row until the workspace has hydrated', async () => {
            expect(component.paneRowReady).toBe(false);

            await ready(component);

            expect(component.paneRowReady).toBe(true);
        });

        it('replaces a restored workspace with the connection the query names', async () => {
            component = buildComponent({
                openQueryId: 'c-open',
                workspace: { panes: [{ connectionId: 'c1', rootId: 'b1', permission: null }, { connectionId: 'c2', rootId: 'b2', permission: null }], focusedIndex: 0 },
            });

            await ready(component);

            expect(panes.panes.length).toBe(1);
            expect(panes.panes[0].storageDescriptor?.connectionId).toBe('c-open');
        });

        // Open a connection, hit Back: the callback would replace the saved workspace with
        // one pane and rewrite the URL of the page the user is now on.
        it('does nothing when the shell is destroyed before hydration lands', async () => {
            let hydrate!: () => void;
            state.whenReady.mockReturnValue(new Promise<void>(resolve => hydrate = resolve));
            component = buildComponent({ openQueryId: 'c-open' });
            const replaced = vi.spyOn(panes, 'replaceWith').mockImplementation(() => undefined);
            component.ngOnInit();

            destroy();
            hydrate();
            await panes.whenHydrated;
            await Promise.resolve();

            expect(replaced).not.toHaveBeenCalled();
            expect(router.navigate).not.toHaveBeenCalled();
            expect(component.paneRowReady).toBe(false);
        });

        // Location.replaceState moves the bar without updating the router's tree, which
        // then still names the connection — and the Explorer's next relative navigation
        // writes it back, so a reload replaces the workspace with a connection the user
        // has since left. Staying on this route entry is the other half: a cross-route
        // strip rebuilds the shell and runs its guard again.
        it('strips the consumed query param through the router, without leaving the route entry', async () => {
            component = buildComponent({ openQueryId: 'c-open' });

            await ready(component);

            expect(router.navigate).toHaveBeenCalledWith([], {
                relativeTo: activatedRoute,
                queryParams: { open: null },
                queryParamsHandling: 'merge',
                replaceUrl: true,
            });
            expect(location.replaceState).not.toHaveBeenCalled();
        });

        // The strip rebuilds the shell, so the outgoing one must not mount panes that the
        // incoming one immediately mounts again.
        it('holds the pane row closed until the strip navigation lands', async () => {
            let strip!: () => void;
            router.navigate.mockReturnValue(new Promise<boolean>(resolve => strip = () => resolve(true)));
            component = buildComponent({ openQueryId: 'c-open' });

            await ready(component);
            expect(component.paneRowReady).toBe(false);

            strip();
            await flush();

            expect(component.paneRowReady).toBe(true);
        });

        // The shell the strip rebuilds opens the row. A late resolve reaching the one it
        // replaced would seed a cap off a host that is no longer laid out.
        it('leaves the pane row closed when the strip destroyed this shell', async () => {
            let strip!: () => void;
            router.navigate.mockReturnValue(new Promise<boolean>(resolve => strip = () => resolve(true)));
            component = buildComponent({ openQueryId: 'c-open' });

            await ready(component);
            destroy();
            strip();
            await flush();

            expect(component.paneRowReady).toBe(false);
        });

        // A canActivate guard that errors rejects the navigation without destroying this
        // shell, so nothing else would ever open the row: the user is left with a toolbar
        // over empty space that only a reload clears.
        it('opens the pane row when the strip navigation is rejected', async () => {
            router.navigate.mockImplementation(() => Promise.reject(new Error('guard failed')));
            component = buildComponent({ openQueryId: 'c-open' });

            await ready(component);

            expect(component.paneRowReady).toBe(true);
        });

        // A cancelled navigation resolves false and leaves the id in the router's tree.
        // Opening the row anyway is deliberate: that degrades to the known stale-tree
        // state, where gating on the result would strand the row closed for good.
        it('opens the pane row when the strip navigation is cancelled', async () => {
            router.navigate.mockImplementation(() => Promise.resolve(false));
            component = buildComponent({ openQueryId: 'c-open' });

            await ready(component);

            expect(component.paneRowReady).toBe(true);
        });

        it('leaves the URL alone when it carries no connection', async () => {
            await ready(component);

            expect(router.navigate).not.toHaveBeenCalled();
            expect(location.replaceState).not.toHaveBeenCalled();
        });

        // rowWidth is unset until the row is measured, and a cap computed from it
        // strands focus on pane 0.
        it('keeps restored focus when the row has not been measured yet', async () => {
            component = buildComponent({
                rowWidth: null,
                workspace: {
                    panes: [
                        { connectionId: 'c1', rootId: 'b1', permission: null },
                        { connectionId: 'c2', rootId: 'b2', permission: null },
                    ],
                    focusedIndex: 1,
                },
            });

            await ready(component);

            expect(panes.panes.find(p => p.id === panes.focusedId)
                ?.storageDescriptor?.connectionId).toBe('c2');

            // And the cap that arrives with the first measurement leaves it there.
            (component as any).rowWidth = TWO_PANE_WIDTH;
            (component as any).applyCap();

            expect(panes.renderedPanes.length).toBe(2);
            expect(panes.panes.find(p => p.id === panes.focusedId)
                ?.storageDescriptor?.connectionId).toBe('c2');
        });
    });

    // ExplorerPanesService is an SvModule provider, so a shell mounted a second time
    // finds whenHydrated already settled — and the gate then runs before the persisted
    // view lands, which is the opposite of the first mount's order.
    describe('a second mount over the same panes service', () => {
        const twoPanes: PersistedWorkspace = {
            panes: [
                { connectionId: 'c1', rootId: 'b1', permission: null },
                { connectionId: 'c2', rootId: 'b2', permission: null },
            ],
            focusedIndex: 1,
        };

        it('keeps focus on the restored pane', async () => {
            const first = buildComponent({ workspace: twoPanes });
            await ready(first);
            const live = panes;
            const restored = live.focusedId;
            expect(restored).toBe(live.panes[1].id);
            first.ngOnDestroy();
            destroy();

            // Unmeasured until the gate seeds it, exactly as a freshly mounted shell is.
            const second = buildComponent({ workspace: twoPanes, livePanes: live, rowWidth: null, hostWidth: TWO_PANE_WIDTH });
            await ready(second);
            await Promise.resolve();

            expect(live.renderedPanes.length).toBe(2);
            expect(live.focusedId).toBe(restored);
        });
    });

    describe('adding a pane', () => {
        it('clears a leftover ?path off the URL', async () => {
            await ready(component);

            component.addPane();

            expect(panes.panes.length).toBe(2);
            expect(location.replaceState).toHaveBeenCalledWith('/s3-explorer');
        });

        it('does not touch the URL when the add is refused', async () => {
            component = buildComponent({ rowWidth: 800 });
            await ready(component);

            component.addPane();

            expect(panes.panes.length).toBe(1);
            expect(location.replaceState).not.toHaveBeenCalled();
        });
    });

    describe('the width cap', () => {
        it('fits two panes at a two-pane width in the Explorer view', async () => {
            await ready(component);

            expect(panes.canAdd).toBe(true);
        });

        // The tree-table stays single-pane until a later stage — and the add
        // button is not the only way in, since the view toggle reaches it too.
        it('holds the tree-table to one pane however wide the window is', async () => {
            await ready(component);
            component.addPane();
            expect(panes.renderedPanes.length).toBe(2);

            component.onViewChange('tree-table');

            expect(panes.panes.length).toBe(2);
            expect(panes.renderedPanes.length).toBe(1);
            expect(panes.canAdd).toBe(false);
        });

        it('gives the second pane back when the Explorer view returns', async () => {
            await ready(component);
            component.addPane();
            component.onViewChange('tree-table');

            component.onViewChange('explorer');

            expect(panes.renderedPanes.length).toBe(2);
        });

        it('holds one pane when opened narrow, where the shell starts on the tree-table', async () => {
            component = buildComponent({ isNarrow: true });
            await ready(component);

            expect(panes.canAdd).toBe(false);
        });

        it('holds one pane in a window too narrow for two', async () => {
            component = buildComponent({ rowWidth: 800 });
            await ready(component);

            expect(panes.canAdd).toBe(false);
        });

        // Panes are user-owned: a width that cannot fit another pane must not cull
        // the ones already open, or anything open in them goes with them.
        it('keeps every open pane rendered in a window too narrow for them', async () => {
            await ready(component);
            component.addPane();
            expect(panes.renderedPanes.length).toBe(2);

            (component as any).rowWidth = 390;
            (component as any).applyCap();

            expect(panes.renderedPanes.length).toBe(2);
        });

        // A boundary takes a 7px gutter outside both panes' border boxes, so two panes
        // need 520 + 7 + 520 before the second one is offered.
        it('counts the gutter when it decides another pane fits', async () => {
            await ready(component);

            (component as any).rowWidth = 1046;
            (component as any).applyCap();
            expect(panes.canAdd, 'a gutter short of two panes').toBe(false);

            (component as any).rowWidth = 1047;
            (component as any).applyCap();
            expect(panes.canAdd, 'two panes and their gutter').toBe(true);
        });

        // The cap holds at the open pane count, so closing one has to lower it again
        // or the button comes back at a width that fits fewer panes than it offers.
        it('stops offering another pane after a close at a width that fits one', async () => {
            await ready(component);
            component.addPane();
            expect(panes.panes.length).toBe(2);

            (component as any).rowWidth = 800;
            (component as any).applyCap();
            component.closePane(panes.panes[1].id);

            expect(panes.canAdd).toBe(false);
        });
    });

    describe('the selector the shell hosts', () => {
        it('takes it onto the toolbar line for the tree-table', async () => {
            await ready(component);
            component.onViewChange('tree-table');

            expect(component.shellHostsSelector).toBe(true);
        });

        it('leaves it to the panes for the Explorer view, however many are open', async () => {
            await ready(component);
            expect(component.renderedView).toBe('explorer');
            expect(component.shellHostsSelector).toBe(false);

            component.addPane();
            expect(component.shellHostsSelector).toBe(false);

            component.panes.remove(component.panes.panes[1].id);
            expect(component.shellHostsSelector).toBe(false);
        });

        // What is on screen decides, not what is in the list: a second pane the
        // tree-table is holding back must not push the selector into a header row.
        it('keeps it on the toolbar line while a second pane is held back', async () => {
            await ready(component);
            component.addPane();

            component.onViewChange('tree-table');

            expect(panes.panes.length).toBe(2);
            expect(panes.renderedPanes.length).toBe(1);
            expect(component.shellHostsSelector).toBe(true);
        });

        // Below 768px the toolbar row is not rendered at all, so hosting the selector
        // there would leave the user no way to pick a connection or bucket.
        it('leaves it in the pane header while narrow, where there is no toolbar', async () => {
            component = buildComponent({ isNarrow: true });
            await ready(component);

            expect(component.renderedView).toBe('tree-table');
            expect(component.shellHostsSelector).toBe(false);
        });

        it('reads the focused pane record, not the first', async () => {
            await ready(component);
            panes.setDescriptor(panes.focusedId, { connectionId: 'c1', rootId: 'b1' });

            expect(component.focusedDescriptor).toEqual({ connectionId: 'c1', rootId: 'b1' });

            // add() clones, so the second pane has to be moved off the clone before
            // this can tell "focused" from "first" at all.
            component.addPane();
            panes.setDescriptor(panes.focusedId, { connectionId: 'c2', rootId: 'b2' });

            expect(component.focusedDescriptor).toEqual({ connectionId: 'c2', rootId: 'b2' });
            expect(panes.panes[0].storageDescriptor).toEqual({ connectionId: 'c1', rootId: 'b1' });
        });

        it('writes a selection back to the focused pane, not the first', async () => {
            await ready(component);
            component.addPane();
            const second = panes.focusedId;

            component.onFocusedBucketSelect({ connectionId: 'c2', rootId: 'b2' });

            expect(panes.panes.find(p => p.id === second)?.storageDescriptor).toEqual({ connectionId: 'c2', rootId: 'b2' });
            expect(panes.panes[0].storageDescriptor).toBeNull();
        });
    });

    describe('toolbar slot', () => {
        it('outlets the focused pane template and follows focus', async () => {
            const first = {} as TemplateRef<void>;
            const second = {} as TemplateRef<void>;
            await ready(component);
            registry.setTemplate(panes.panes[0].id, first);
            expect(component.toolbarTemplate).toBe(first);

            component.addPane();
            expect(component.toolbarTemplate).toBeNull();

            registry.setTemplate(panes.panes[1].id, second);
            expect(component.toolbarTemplate).toBe(second);

            panes.focus(panes.panes[0].id);
            expect(component.toolbarTemplate).toBe(first);
        });

        // Switching views destroys the held-back pane's view, which republishes on
        // the way out. The shell must still be listening when that pane comes back.
        it('recovers the template when a pane the tree-table held back is rendered again', async () => {
            await ready(component);
            component.addPane();
            const second = panes.panes[1].id;
            const template = {} as TemplateRef<void>;
            registry.setTemplate(second, template);

            component.onViewChange('tree-table');
            registry.setTemplate(second, null);
            expect(panes.renderedPanes.length).toBe(1);

            component.onViewChange('explorer');
            panes.focus(second);
            registry.setTemplate(second, template);

            expect(component.toolbarTemplate).toBe(template);
        });

        it('reports the selection count from the focused pane', async () => {
            await ready(component);
            const first = panes.panes[0].id;
            registry.setSelectionCount(first, 2);
            expect(component.selectionCount).toBe(2);

            component.addPane();
            const second = panes.panes[1].id;
            expect(component.selectionCount).toBe(0);

            registry.setSelectionCount(second, 3);
            expect(component.selectionCount).toBe(3);

            panes.focus(first);
            expect(component.selectionCount).toBe(2);
        });
    });

    describe('narrow-screen gate', () => {
        it('renders the tree-table while narrow even though explorer is persisted', async () => {
            component = buildComponent({ isNarrow: true });
            await ready(component);
            expect(component.renderedView).toBe('tree-table');
        });

        it('leaves the persisted view untouched while narrow', async () => {
            component = buildComponent({ isNarrow: true });
            await ready(component);
            expect(component.activeView).toBe('explorer');
        });

        it('renders the persisted view when not narrow', async () => {
            await ready(component);
            expect(component.renderedView).toBe('explorer');
        });
    });

    // The snapshot is the FIRST reading after mount; emissions after it are the
    // resize listener, which must never replace the rendered view.
    describe('resizes after mount', () => {
        it('a widening resize does not restore the saved view after a narrow open', async () => {
            const narrow = new Subject<boolean>();
            component = buildComponent({ isNarrow$: narrow });
            await ready(component);

            narrow.next(true);
            expect(component.renderedView).toBe('tree-table');

            narrow.next(false);
            expect(component.renderedView).toBe('tree-table');
        });

        it('a narrowing resize does not swap the view away after a wide open', async () => {
            const narrow = new Subject<boolean>();
            component = buildComponent({ isNarrow$: narrow });
            await ready(component);

            narrow.next(false);
            expect(component.renderedView).toBe('explorer');

            narrow.next(true);
            expect(component.renderedView).toBe('explorer');
        });

        // The toggle is unreachable below 768px, but a window widened after a narrow
        // open shows it again — a manual choice must be able to end the forcing.
        it('a manual toggle ends the mount-time forcing', async () => {
            const narrow = new Subject<boolean>();
            component = buildComponent({ isNarrow$: narrow });
            await ready(component);

            narrow.next(true);
            expect(component.renderedView).toBe('tree-table');

            component.onViewChange('explorer');
            expect(component.renderedView).toBe('explorer');
        });
    });
    describe('the boundary between panes', () => {
        // Real elements in the document: the handler measures them, so a stubbed
        // getBoundingClientRect would be the test reading back its own numbers.
        let row: HTMLElement;

        function mountRow(): HTMLElement {
            row = document.createElement('div');
            row.style.display = 'flex';
            row.innerHTML = '<div style="flex:0 0 600px"></div><div style="flex:0 0 7px"></div><div style="flex:0 0 600px"></div>';
            document.body.appendChild(row);
            return row.children[1] as HTMLElement;
        }

        async function twoPanes(): Promise<void> {
            await ready(component);
            component.panes.setDescriptor(component.panes.panes[0].id, { connectionId: 'c1', rootId: 'b1' } as any);
            component.panes.add();
            component.panes.setDescriptor(component.panes.panes[1].id, { connectionId: 'c1', rootId: 'b1' } as any);
            state.saveWorkspace.mockClear();
        }

        afterEach(() => row?.remove());

        it('widens the pane on the left when the boundary is nudged right', async () => {
            await twoPanes();
            const gutter = mountRow();
            gutter.addEventListener('keydown', e => component.onGutterKey(e as KeyboardEvent, 1));

            gutter.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));

            expect(component.panes.panes[0].weight).toBeGreaterThan(component.panes.panes[1].weight);
            expect(state.saveWorkspace).toHaveBeenCalledTimes(1);
        });

        // Home and End go to the stops, where the narrower pane is at its minimum.
        it('moves the boundary to either stop on Home and End', async () => {
            await twoPanes();
            const gutter = mountRow();
            gutter.addEventListener('keydown', e => component.onGutterKey(e as KeyboardEvent, 1));

            gutter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
            const [left, right] = component.panes.panes.map(p => p.weight!);
            expect(1200 * left / (left + right)).toBeCloseTo(MIN_PANE_WIDTH, 5);

            gutter.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
            const [left2, right2] = component.panes.panes.map(p => p.weight!);
            expect(1200 * right2 / (left2 + right2)).toBeCloseTo(MIN_PANE_WIDTH, 5);
        });

        it('reports the left pane\'s share as the separator\'s value', async () => {
            await twoPanes();
            expect(component.gutterValue(1)).toBe(50);
            component.panes.setWeights([
                { id: component.panes.panes[0].id, weight: 3 },
                { id: component.panes.panes[1].id, weight: 1 },
            ]);
            expect(component.gutterValue(1)).toBe(75);
        });

        // A move event per pixel writing the workspace on each one is what the
        // uncommitted form of setWeights exists to prevent.
        it('writes the workspace once for a whole drag', async () => {
            await twoPanes();
            const gutter = mountRow();
            // A dispatched PointerEvent has no live pointer behind it, so the real
            // capture call throws. Nothing these assertions read depends on it.
            vi.spyOn(gutter, 'setPointerCapture').mockImplementation(() => undefined);
            vi.spyOn(gutter, 'releasePointerCapture').mockImplementation(() => undefined);
            gutter.addEventListener('pointerdown', e => component.startPaneDrag(e as PointerEvent, 1));

            gutter.dispatchEvent(new PointerEvent('pointerdown', { button: 0, isPrimary: true, clientX: 600, bubbles: true, cancelable: true }));
            for (const clientX of [610, 620, 630]) {
                gutter.dispatchEvent(new PointerEvent('pointermove', { clientX, bubbles: true }));
            }
            gutter.dispatchEvent(new PointerEvent('pointerup', { clientX: 630, bubbles: true }));

            expect(component.panes.panes[0].weight).toBeGreaterThan(component.panes.panes[1].weight);
            expect(state.saveWorkspace).toHaveBeenCalledTimes(1);
        });

        // pointerdown fires for every button. A middle-click dragged and persisted a
        // resize, and a right-click left the move listener live behind the context
        // menu, so bare mouse movement went on resizing.
        it('ignores a press on the boundary that is not the primary button', async () => {
            await twoPanes();
            const gutter = mountRow();
            vi.spyOn(gutter, 'setPointerCapture').mockImplementation(() => undefined);
            vi.spyOn(gutter, 'releasePointerCapture').mockImplementation(() => undefined);
            gutter.addEventListener('pointerdown', e => component.startPaneDrag(e as PointerEvent, 1));
            const before = component.panes.panes.map(pane => pane.weight);

            gutter.dispatchEvent(new PointerEvent('pointerdown', { button: 1, isPrimary: true, clientX: 600, bubbles: true, cancelable: true }));
            gutter.dispatchEvent(new PointerEvent('pointermove', { clientX: 700, bubbles: true }));

            expect(gutter.classList.contains('dragging')).toBe(false);
            expect(component.panes.panes.map(pane => pane.weight)).toEqual(before);
        });
    });
});
