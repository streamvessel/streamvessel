import { Component, EventEmitter, Input, NO_ERRORS_SCHEMA, Output, ChangeDetectionStrategy } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ExplorerPaneComponent } from './explorer-pane.component';
import { ExplorerNavStateService } from '../../service/explorer-nav-state.service';
import { ExplorerToolbarSlotRegistry } from '../../service/explorer-toolbar-slot-registry.service';
import { ExplorerToolbarSlotService } from '../../service/explorer-toolbar-slot.service';

// Real, not schema-ignored: the pane's only job here is to pass these through, and
// an unknown element swallows the bindings that would prove it.
@Component({ selector: 'app-bucket-selector', template: '', changeDetection: ChangeDetectionStrategy.Eager,
 standalone: false })
class BucketSelectorStubComponent {
    @Input()
    connectionId: string | null = null;
    @Input()
    bucket: any;
    @Output()
    bucketSelect = new EventEmitter<any>();
}

@Component({
    template: `
        <app-explorer-pane [view]="view" [pane]="left" [multiPane]="multiPane" [showHeader]="showHeader"></app-explorer-pane>
        <app-explorer-pane [view]="view" [pane]="right" [multiPane]="multiPane" [showHeader]="showHeader"></app-explorer-pane>
    `,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class TwoPaneHostComponent {
    left: any = { id: 'pane-left', storageDescriptor: null };
    right: any = { id: 'pane-right', storageDescriptor: null };
    view: 'explorer' | 'tree-table' = 'explorer';
    multiPane = true;
    showHeader = true;
}

describe('ExplorerPaneComponent', () => {

    function paneAt(fixture: ComponentFixture<TwoPaneHostComponent>, index: number) {
        return fixture.debugElement.queryAll(By.directive(ExplorerPaneComponent))[index];
    }

    function navOf(fixture: ComponentFixture<TwoPaneHostComponent>, index: number): ExplorerNavStateService {
        return paneAt(fixture, index).injector.get(ExplorerNavStateService);
    }

    beforeEach(() => {
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            declarations: [ExplorerPaneComponent, TwoPaneHostComponent, BucketSelectorStubComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [ExplorerToolbarSlotRegistry],
        });
    });

    it('gives each pane its own navigation state', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.detectChanges();

        expect(navOf(fixture, 0)).not.toBe(navOf(fixture, 1));
    });

    it('gives each pane its own toolbar slot', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.detectChanges();

        expect(paneAt(fixture, 0).injector.get(ExplorerToolbarSlotService))
            .not.toBe(paneAt(fixture, 1).injector.get(ExplorerToolbarSlotService));
    });

    it('publishes each pane template under that pane id', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.detectChanges();
        const registry = TestBed.inject(ExplorerToolbarSlotRegistry);
        const template: any = {};

        paneAt(fixture, 1).injector.get(ExplorerToolbarSlotService).setTemplate(template);

        let onLeft: any;
        let onRight: any;
        registry.templateFor('pane-left').subscribe(t => onLeft = t);
        registry.templateFor('pane-right').subscribe(t => onRight = t);
        expect(onLeft).toBeNull();
        expect(onRight).toBe(template);
    });

    it('pushes its own record into its own navigation state', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.detectChanges();

        fixture.componentInstance.left = { id: 'pane-left', storageDescriptor: { connectionId: 'c1', rootId: 'b1' } };
        fixture.componentInstance.right = { id: 'pane-right', storageDescriptor: { connectionId: 'c2', rootId: 'b2' } };
        fixture.detectChanges();

        expect(navOf(fixture, 0).storageDescriptor).toEqual({ connectionId: 'c1', rootId: 'b1' });
        expect(navOf(fixture, 1).storageDescriptor).toEqual({ connectionId: 'c2', rootId: 'b2' });
    });

    // A selection that never reaches the record must not move this pane's view
    // either — that is what lets the shell host the selector for the tree-table.
    it('reports a selection rather than applying it itself', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.componentInstance.view = 'tree-table';
        fixture.detectChanges();
        const selector = paneAt(fixture, 0).query(By.directive(BucketSelectorStubComponent));
        const reported = vi.fn();
        paneAt(fixture, 0).componentInstance.descriptorChange.subscribe(reported);

        selector.componentInstance.bucketSelect.emit({ connectionId: 'c9', rootId: 'b9' });

        expect(reported).toHaveBeenCalledWith({ connectionId: 'c9', rootId: 'b9' });
        expect(navOf(fixture, 0).storageDescriptor).toBeNull();
    });

    // The selector is destroyed and rebuilt whenever it moves between the toolbar and
    // a pane header — crossing 768px in the tree-table does it. Its init re-emits the
    // storage it already had, and acting on that reloads the listing and drops the
    // user's scroll position.
    it('ignores a new record that names the storage it is already showing', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.componentInstance.left = { id: 'pane-left', storageDescriptor: { connectionId: 'c1', rootId: 'b1' } };
        fixture.detectChanges();
        const push = vi.spyOn(navOf(fixture, 0), 'setStorageDescriptor');

        fixture.componentInstance.left = { id: 'pane-left', storageDescriptor: { connectionId: 'c1', rootId: 'b1' } };
        fixture.detectChanges();

        expect(push).not.toHaveBeenCalled();

        fixture.componentInstance.left = { id: 'pane-left', storageDescriptor: { connectionId: 'c1', rootId: 'b2' } };
        fixture.detectChanges();

        expect(push).toHaveBeenCalledTimes(1);
    });

    // Same bucket, different scope: relative keys mean different objects, so this one
    // does have to reach the view.
    it('applies a record that keeps the bucket but changes the scope', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.componentInstance.left = { id: 'pane-left', storageDescriptor: { connectionId: 'c1', rootId: 'b1' } };
        fixture.detectChanges();
        const push = vi.spyOn(navOf(fixture, 0), 'setStorageDescriptor');

        fixture.componentInstance.left = { id: 'pane-left', storageDescriptor: { connectionId: 'c1', rootId: 'b1', rootPrefix: 'team/a/' } };
        fixture.detectChanges();

        expect(push).toHaveBeenCalledTimes(1);
    });

    // A pane restored from an older workspace carries no edit rights until the selector resolves them.
    it('applies a record that only changes who may edit the connection', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.componentInstance.left = { id: 'pane-left', storageDescriptor: { connectionId: 'c1', rootId: 'b1' } };
        fixture.detectChanges();
        const push = vi.spyOn(navOf(fixture, 0), 'setStorageDescriptor');

        fixture.componentInstance.left = { id: 'pane-left', storageDescriptor: { connectionId: 'c1', rootId: 'b1', editableConnection: true } };
        fixture.detectChanges();

        expect(push).toHaveBeenCalledTimes(1);
    });

    // A pane restored from an older workspace does not say the connection is the user's own yet.
    it('applies a record that only says the connection is the user\'s own', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.componentInstance.left = { id: 'pane-left', storageDescriptor: { connectionId: 'c1', rootId: 'b1' } };
        fixture.detectChanges();
        const push = vi.spyOn(navOf(fixture, 0), 'setStorageDescriptor');

        fixture.componentInstance.left = { id: 'pane-left', storageDescriptor: { connectionId: 'c1', rootId: 'b1', ownsConnection: true } };
        fixture.detectChanges();

        expect(push).toHaveBeenCalledTimes(1);
    });

    it('draws no header for the Explorer view, even when asked to', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.componentInstance.showHeader = true;
        fixture.detectChanges();

        expect(paneAt(fixture, 0).nativeElement.querySelector('.pane-header')).toBeNull();
    });

    // The phone case for the tree-table, which has no breadcrumb to carry a chip.
    it('draws a header for the tree-table when the shell cannot host the selector', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.componentInstance.view = 'tree-table';
        fixture.componentInstance.multiPane = false;
        fixture.detectChanges();

        expect(paneAt(fixture, 0).nativeElement.querySelector('.pane-header')).not.toBeNull();
        expect(paneAt(fixture, 0).nativeElement.classList).not.toContain('multi-pane');
    });

    // Without this, showHeader could be deleted outright with the suite green.
    it('drops the tree-table header when the shell hosts the selector instead', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.componentInstance.view = 'tree-table';
        fixture.componentInstance.showHeader = false;
        fixture.detectChanges();

        expect(paneAt(fixture, 0).nativeElement.querySelector('.pane-header')).toBeNull();
    });

    it('renders the view its input names', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.detectChanges();

        expect(paneAt(fixture, 0).nativeElement.querySelector('app-file-explorer')).not.toBeNull();
        expect(paneAt(fixture, 0).nativeElement.querySelector('app-s3-explorer')).toBeNull();
    });

    it('asks to be focused when clicked, and stays quiet once focused', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.detectChanges();
        const pane = paneAt(fixture, 0).componentInstance as ExplorerPaneComponent;
        const asked = vi.fn();
        pane.focusRequested.subscribe(asked);

        paneAt(fixture, 0).nativeElement.dispatchEvent(new MouseEvent('mousedown'));
        expect(asked).toHaveBeenCalledTimes(1);

        pane.focused = true;
        paneAt(fixture, 0).nativeElement.dispatchEvent(new MouseEvent('mousedown'));
        expect(asked).toHaveBeenCalledTimes(1);
    });

    it('asks to be focused when focus lands inside it', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.detectChanges();
        const asked = vi.fn();
        paneAt(fixture, 1).componentInstance.focusRequested.subscribe(asked);

        paneAt(fixture, 1).nativeElement.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));

        expect(asked).toHaveBeenCalledTimes(1);
    });

    it('passes its selector inputs down in the tree-table header', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.componentInstance.view = 'tree-table';
        fixture.componentInstance.left = { id: 'pane-left', storageDescriptor: { connectionId: 'c1', rootId: 'b1' } };
        fixture.detectChanges();
        const selector = paneAt(fixture, 0).query(By.directive(BucketSelectorStubComponent));

        expect(selector.componentInstance.connectionId).toBe('c1');
        expect(selector.componentInstance.bucket).toBe('b1');
    });

    it('hides its close button while it is the only pane', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.componentInstance.multiPane = false;
        fixture.detectChanges();
        paneAt(fixture, 0).componentInstance.focused = true;
        fixture.detectChanges();

        expect(paneAt(fixture, 0).nativeElement.querySelector('[data-testid="pane-close"]')).toBeNull();
        expect(paneAt(fixture, 0).nativeElement.classList).not.toContain('focused-pane');
        expect(paneAt(fixture, 0).nativeElement.classList).not.toContain('multi-pane');
    });

    it('shows its close button once a second pane exists, and marks only the focused one', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.detectChanges();
        paneAt(fixture, 0).componentInstance.focused = true;
        fixture.detectChanges();

        expect(paneAt(fixture, 0).nativeElement.querySelector('[data-testid="pane-close"]')).not.toBeNull();
        expect(paneAt(fixture, 0).nativeElement.classList).toContain('focused-pane');
        expect(paneAt(fixture, 0).nativeElement.classList).toContain('multi-pane');
        expect(paneAt(fixture, 1).nativeElement.classList).not.toContain('focused-pane');
        expect(paneAt(fixture, 1).nativeElement.classList).toContain('multi-pane');
    });

    // Beside the list rather than at the far end of the toolbar, and only on the pane
    // the shell names: the row's room for another pane is room after the last one.
    it('offers Add pane beside its list only when the shell says it may', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.detectChanges();
        const pane = paneAt(fixture, 1);
        const button = () => pane.nativeElement.querySelector('[data-testid="add-pane"]') as HTMLElement | null;

        expect(button()).toBeNull();

        pane.componentInstance.addable = true;
        fixture.detectChanges();
        let asked = 0;
        pane.componentInstance.addRequested.subscribe(() => asked++);
        button()!.click();

        expect(button()!.hasAttribute('listEnd'), 'the slot FileExplorer projects beside its list').toBe(true);
        // An icon alone: its name and its hover text say what it does.
        expect(button()!.getAttribute('aria-label')).toBe('Open another pane beside this one');
        expect(button()!.getAttribute('ptooltip') ?? button()!.getAttribute('pTooltip')).toBe('Open another pane beside this one');
        expect(asked).toBe(1);
        expect(paneAt(fixture, 0).nativeElement.querySelector('[data-testid="add-pane"]')).toBeNull();
    });

    it('offers no Add pane in the tree-table, which is one pane', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.componentInstance.view = 'tree-table';
        fixture.detectChanges();
        paneAt(fixture, 0).componentInstance.addable = true;
        fixture.detectChanges();

        expect(paneAt(fixture, 0).nativeElement.querySelector('[data-testid="add-pane"]')).toBeNull();
    });

    // A positioned pane becomes the containing block for popups rendered inside it, and
    // PrimeNG writes document coordinates into them.
    it('does not position itself, even beside another pane', () => {
        const fixture = TestBed.createComponent(TwoPaneHostComponent);
        fixture.detectChanges();

        expect(paneAt(fixture, 0).nativeElement.classList).toContain('multi-pane');
        expect(getComputedStyle(paneAt(fixture, 0).nativeElement).position).toBe('static');
    });
});
