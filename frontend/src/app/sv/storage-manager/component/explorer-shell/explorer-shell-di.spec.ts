import { NEVER } from 'rxjs';
import { Location } from '@angular/common';
import { provideLocationMocks } from '@angular/common/testing';
import { Component, NO_ERRORS_SCHEMA, ChangeDetectionStrategy } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router, RouterOutlet, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { ExplorerShellComponent } from './explorer-shell.component';
import { SV_ROUTES } from '../../../sv-routing.module';
import { AccountService } from '../../../common/service/account.service';
import { ExplorerPaneComponent } from '../explorer-pane/explorer-pane.component';
import { S3StateService } from '../../service/s3-state.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { LayoutService } from '../../../../layout/service/app.layout.service';
import { ExplorerPanesService } from '../../service/explorer-panes.service';
import { ExplorerToolbarSlotRegistry } from '../../service/explorer-toolbar-slot-registry.service';
import { spyObj } from '../../../../../testing/spy-obj';

// The sibling spec builds this component with `new`, so it cannot see a DI failure
// or anything the template does. Rendering it through the injector is what catches a
// dependency the shell can no longer resolve, and what puts real panes in the row.
describe('ExplorerShellComponent DI', () => {

    let fixture: ComponentFixture<ExplorerShellComponent>;
    let panes: ExplorerPanesService;

    function renderedPanes() {
        return fixture.debugElement.queryAll(By.directive(ExplorerPaneComponent));
    }

    beforeEach(async () => {
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            declarations: [ExplorerShellComponent, ExplorerPaneComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: S3StateService, useValue: {
                        whenReady: () => Promise.resolve(), getActiveView: () => 'tree-table', saveActiveView: () => { }, activeView$: NEVER,
                        getWorkspace: () => null, saveWorkspace: () => { },
                    } },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackExplorerViewSelected', 'trackPaneAdded', 'trackPaneRemoved']) },
                { provide: LayoutService, useValue: { isNarrow$: of(false) } },
                { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } },
                ExplorerPanesService,
                ExplorerToolbarSlotRegistry,
            ],
        });

        fixture = TestBed.createComponent(ExplorerShellComponent);
        panes = TestBed.inject(ExplorerPanesService);
        fixture.detectChanges();
        // The row is withheld until the workspace hydrates, and the observer arrives with it.
        await panes.whenHydrated;
        fixture.detectChanges();
        // A real ResizeObserver is watching the fixture, and it would clamp the cap to
        // the fixture's own width at an arbitrary later tick. Drop it and drive the
        // width by hand so nothing here races it.
        (fixture.componentInstance as any).observer?.disconnect();
        (fixture.componentInstance as any).rowWidth = 3000;
        fixture.componentInstance.onViewChange('explorer');
        fixture.detectChanges();
    });

    it('constructs through the injector', () => {
        expect(fixture.componentInstance).toBeTruthy();
    });

    it('renders no pane until the workspace has hydrated', async () => {
        const fresh = TestBed.createComponent(ExplorerShellComponent);
        fresh.detectChanges();

        expect(fresh.debugElement.queryAll(By.directive(ExplorerPaneComponent)).length).toBe(0);

        await TestBed.inject(ExplorerPanesService).whenHydrated;
        fresh.detectChanges();

        expect(fresh.debugElement.queryAll(By.directive(ExplorerPaneComponent)).length).toBe(1);
        fresh.destroy();
    });

    // The observer only lands after the row is in the DOM. Without a seed the first
    // render caps to one pane, which creates and destroys the shell's bucket selector.
    it('measures the host before opening the gate', async () => {
        const fresh = TestBed.createComponent(ExplorerShellComponent);
        fresh.detectChanges();

        expect((fresh.componentInstance as any).rowWidth).toBeNull();

        await TestBed.inject(ExplorerPanesService).whenHydrated;

        expect((fresh.componentInstance as any).rowWidth).toBeGreaterThan(0);
        expect(fresh.componentInstance.paneRowReady).toBe(true);
        fresh.destroy();
    });

    it('attaches the resize observer to the pane row once it appears', async () => {
        const observe = vi.spyOn(ResizeObserver.prototype, 'observe').mockImplementation(() => undefined);
        const fresh = TestBed.createComponent(ExplorerShellComponent);
        fresh.detectChanges();

        expect(observe).not.toHaveBeenCalled();

        await TestBed.inject(ExplorerPanesService).whenHydrated;
        fresh.detectChanges();

        expect(observe).toHaveBeenCalledTimes(1);
        expect(observe).toHaveBeenCalledWith(fresh.nativeElement.querySelector('.explorer-panes'));
        fresh.destroy();
    });

    it('renders one pane per record', () => {
        expect(renderedPanes().length).toBe(1);

        panes.add();
        fixture.detectChanges();

        expect(renderedPanes().length).toBe(2);
    });

    it('records a pane descriptor change against that pane', () => {
        const pane = renderedPanes()[0].componentInstance as ExplorerPaneComponent;

        pane.descriptorChange.emit({ connectionId: 'c', rootId: 'b' });
        fixture.detectChanges();

        expect(panes.panes[0].storageDescriptor).toEqual({ connectionId: 'c', rootId: 'b' });
    });

    // setDescriptor replaces the record with a new object of the same id; without
    // trackBy that reads as remove-plus-add and destroys the pane.
    it('keeps the same pane component instance when its descriptor changes', () => {
        const before = renderedPanes()[0].componentInstance;

        panes.setDescriptor(panes.panes[0].id, { connectionId: 'c', rootId: 'b2' });
        fixture.detectChanges();

        expect(renderedPanes()[0].componentInstance).toBe(before);
    });

    it('closes the pane whose close button was pressed', () => {
        panes.add();
        fixture.detectChanges();
        const survivor = panes.panes[0].id;

        renderedPanes()[1].componentInstance.closeRequested.emit();
        fixture.detectChanges();

        expect(panes.panes.length).toBe(1);
        expect(panes.panes[0].id).toBe(survivor);
    });

    // Chrome follows what is on screen, not what is in the list: a second pane the
    // cap is holding back must leave the visible one looking single-pane.
    it('withholds per-pane chrome while only one pane is rendered', () => {
        panes.add();
        fixture.detectChanges();
        expect(renderedPanes()[0].componentInstance.multiPane).toBe(true);

        panes.setMaxPanes(1);
        fixture.detectChanges();

        expect(renderedPanes().length).toBe(1);
        expect(panes.panes.length).toBe(2);
        expect(renderedPanes()[0].componentInstance.multiPane).toBe(false);
        expect(renderedPanes()[0].nativeElement.querySelector('[data-testid="pane-close"]')).toBeNull();
        expect(renderedPanes()[0].nativeElement.classList).not.toContain('focused-pane');
    });

    it('owns the one confirm dialog and downloader', () => {
        expect(fixture.nativeElement.querySelectorAll('p-confirmDialog').length).toBe(1);
        expect(fixture.nativeElement.querySelectorAll('app-file-downloader').length).toBe(1);
    });

    it('renders only up to the cap', () => {
        panes.add();
        panes.add();
        panes.setMaxPanes(2);
        fixture.detectChanges();

        expect(renderedPanes().length).toBe(2);
        expect(panes.panes.length).toBe(3);
    });
});

@Component({ selector: 'app-router-host', template: '<router-outlet></router-outlet>', changeDetection: ChangeDetectionStrategy.Eager,
 standalone: false })
class RouterHostComponent {
}

// isRegistrationCompletedGuard makes this call, uncached, once per activation of a
// route that carries it — so the count reports both guard runs and shell rebuilds.
let registrationChecks = 0;

const EXPLORER_ROUTES = SV_ROUTES.filter(route => route.path.startsWith('s3-explorer'));

// The sibling spec stubs the Router, so it can only see the arguments the shell passes.
// What it cannot see is what the real router does with them: whether the shell is rebuilt
// over a panes service that outlives it, and how many times the route's guard runs. The
// entries come straight from SvRoutingModule, so a change there lands here.
describe('ExplorerShellComponent under the router', () => {

    beforeEach(() => {
        registrationChecks = 0;
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            declarations: [ExplorerShellComponent, ExplorerPaneComponent, RouterHostComponent],
            imports: [RouterOutlet],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: S3StateService, useValue: {
                        whenReady: () => Promise.resolve(), getActiveView: () => 'explorer', saveActiveView: () => { }, activeView$: NEVER,
                        getWorkspace: () => null, saveWorkspace: () => { },
                    } },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackExplorerViewSelected', 'trackPaneAdded', 'trackPaneRemoved']) },
                { provide: LayoutService, useValue: { isNarrow$: of(false) } },
                { provide: AccountService, useValue: { getRegistrationCompleted: () => {
                            registrationChecks++;
                            return of(true);
                        } } },
                // The real table, so a guard dropped from SvRoutingModule fails here.
                provideRouter(EXPLORER_ROUTES),
                provideLocationMocks(),
                ExplorerPanesService,
                ExplorerToolbarSlotRegistry,
            ],
        });
    });

    // Returns the shell the strip navigation rebuilt. Polled rather than counted in ticks:
    // whenStable() returns before both the navigation and the gate that shell opens.
    async function bootedShell(fixture: ComponentFixture<RouterHostComponent>): Promise<ExplorerShellComponent> {
        await TestBed.inject(ExplorerPanesService).whenHydrated;
        let shell: ExplorerShellComponent;
        for (let tick = 0; tick < 20 && !shell?.paneRowReady; tick++) {
            await new Promise(resolve => setTimeout(resolve));
            fixture.detectChanges();
            shell = fixture.debugElement.query(By.directive(ExplorerShellComponent))?.componentInstance;
        }
        if (!shell?.paneRowReady) {
            throw new Error('the shell never opened its pane row');
        }
        return shell;
    }

    // How the connections list opens a connection. The strip stays on this route entry,
    // so the shell survives it and the guard is not asked a second time.
    it('consumes ?open= without rebuilding the shell or re-running its guard', async () => {
        const fixture = TestBed.createComponent(RouterHostComponent);
        const location = TestBed.inject(Location);
        await TestBed.inject(Router).navigateByUrl('/s3-explorer?open=c1');
        fixture.detectChanges();
        const panes = TestBed.inject(ExplorerPanesService);
        const shell = await bootedShell(fixture);

        expect(location.path()).toBe('/s3-explorer');
        expect(panes.panes.length).toBe(1);
        expect(panes.panes[0].storageDescriptor.connectionId).toBe('c1');
        expect(fixture.debugElement.query(By.directive(ExplorerShellComponent)).componentInstance).toBe(shell);
        expect(registrationChecks).toBe(1);
        fixture.destroy();
    });

    // An older /s3-explorer/:id link. The redirect fires before the shell mounts, so
    // the shell never sees a path segment and the guard still runs exactly once.
    it('redirects a :connectionId deep link into ?open= before the shell mounts', async () => {
        const fixture = TestBed.createComponent(RouterHostComponent);
        const location = TestBed.inject(Location);
        await TestBed.inject(Router).navigateByUrl('/s3-explorer/c1?path=docs%2F');
        fixture.detectChanges();
        const panes = TestBed.inject(ExplorerPanesService);
        const shell = await bootedShell(fixture);

        expect(location.path()).toBe('/s3-explorer?path=docs%2F');
        expect(panes.panes.length).toBe(1);
        expect(panes.panes[0].storageDescriptor.connectionId).toBe('c1');
        expect(shell.paneRowReady).toBe(true);
        expect(registrationChecks).toBe(1);
        fixture.destroy();
    });

    it('adds a pane without a navigation that rebuilds the shell', async () => {
        const fixture = TestBed.createComponent(RouterHostComponent);
        // Opened from the connections list, which is the URL addPane has to clean up.
        await TestBed.inject(Router).navigateByUrl('/s3-explorer/c-route');
        fixture.detectChanges();
        const panes = TestBed.inject(ExplorerPanesService);
        const shell = await bootedShell(fixture);
        // A real ResizeObserver would clamp the cap to the fixture's own width at an
        // arbitrary later tick; drive the width by hand instead.
        (shell as any).observer?.disconnect();
        (shell as any).rowWidth = 3000;
        (shell as any).applyCap();
        fixture.detectChanges();

        shell.addPane();
        // Long enough for a navigation to complete, had one been started.
        await new Promise(resolve => setTimeout(resolve));
        fixture.detectChanges();

        expect(fixture.debugElement.query(By.directive(ExplorerShellComponent)).componentInstance).toBe(shell);
        expect(panes.panes.length).toBe(2);
        expect(panes.focusedId).toBe(panes.panes[1].id);
        fixture.destroy();
    });

    // Consuming the param with Location.replaceState left the router's tree naming the
    // connection, and FileExplorerComponent.writePathToUrl navigates relative to that
    // tree — so opening a folder put the id back, pointing at whichever connection the
    // pane had been switched away from. Reloading it then replaced the workspace.
    it('cannot write a connection id back into the URL after consuming it', async () => {
        const fixture = TestBed.createComponent(RouterHostComponent);
        const router = TestBed.inject(Router);
        const location = TestBed.inject(Location);
        await router.navigateByUrl('/s3-explorer/c1');
        fixture.detectChanges();
        const panes = TestBed.inject(ExplorerPanesService);
        const shell = await bootedShell(fixture);

        // The rebuild has to leave the consumed connection mounted and the row open.
        expect(shell.paneRowReady).toBe(true);
        expect(panes.panes.length).toBe(1);
        expect(panes.panes[0].storageDescriptor.connectionId).toBe('c1');
        expect(panes.focusedId).toBe(panes.panes[0].id);

        // The user switches the pane to another connection, then opens a folder: exactly
        // the navigation writePathToUrl makes, off the ActivatedRoute it injects.
        panes.setDescriptor(panes.focusedId, { connectionId: 'c2', rootId: 'bucket' });
        await router.navigate([], {
            relativeTo: fixture.debugElement.query(By.directive(ExplorerShellComponent))
                .injector.get(ActivatedRoute),
            queryParams: { path: 'folder/' },
            queryParamsHandling: 'merge',
            state: { storage: 'c2:bucket' },
        });

        expect(location.path()).toBe('/s3-explorer?path=folder%2F');
        fixture.destroy();
    });
});
