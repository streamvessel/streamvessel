import type { Mock, MockedObject } from 'vitest';
import { ComponentFixture, TestBed, fakeAsync, flush, tick } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA, CUSTOM_ELEMENTS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { By } from '@angular/platform-browser';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { SelectModule } from 'primeng/select';
import { TreeTableModule } from 'primeng/treetable';
import { CheckboxModule } from 'primeng/checkbox';
import { ButtonModule } from 'primeng/button';
import { TooltipModule } from 'primeng/tooltip';
import { ListingStatusComponent } from '../listing-status/listing-status.component';
import { TreeNode, MessageService, ConfirmationService } from 'primeng/api';
import { BehaviorSubject, EMPTY, Observable, of, throwError, Subject, take } from 'rxjs';
import { ConnectionEditor } from '../s3-connections/connection-editor';
import { S3ExplorerComponent } from './s3-explorer.component';
import { ImportFromDriveService } from '../../file-actions/import-from-drive/import-from-drive.service';
import { FeaturesService } from '../../../../service/features.service';
import { ExplorerActionsComponent } from '../explorer-actions/explorer-actions.component';
import { S3ObjectNode } from './s3-object-node';
import { S3StateService } from '../../service/s3-state.service';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { LayoutService } from '../../../../layout/service/app.layout.service';
import { ExplorerService } from './explorer.service';
import { ActionsService } from '../../file-actions/actions.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { FileDropAreaDirective } from '../../../common/directives/file-drop-area/file-drop-area.directive';
import { RowActionRevealDirective } from '../../../common/directives/row-action-reveal.directive';
import { ExpandNameOnHoverDirective } from '../../../common/directives/expand-name-on-hover.directive';
import { ResizeWithoutSortDirective } from '../../../common/directives/resize-without-sort.directive';
import { ExplorerNavStateService } from '../../service/explorer-nav-state.service';
import { NewBucketOffers } from '../../service/new-bucket-offers';
import { ExplorerPanesService, PANE_ID } from '../../service/explorer-panes.service';
import { ExplorerToolbarSlotService } from '../../service/explorer-toolbar-slot.service';
import { TOOLBAR_SLOT_TEST_PROVIDER } from '../../service/testing/pane-testing';
import { ToolbarOutletComponent, expectToolbarRunsHandlers, stampToolbar, stampToolbarElement } from '../testing/toolbar-outlet';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { ActivatedRoute, Router } from '@angular/router';
import { OnboardingStateService } from '../../../../service/onboarding-state.service';
import { HostAccessService } from '../../service/host-access.service';
import { FileHandle, ExistingFileDrop } from '../../../common/directives/file-drop-area/dropped-files';
import { ChangeDetectorRef, DestroyRef, ElementRef, NgZone } from '@angular/core';
import { BucketSearchService } from '../../search/bucket-search.service';
import { ExplorerClipboardService } from '../../file-actions/clipboard/explorer-clipboard.service';
import { ClipboardPasteExecutorService } from '../../file-actions/clipboard/clipboard-paste-executor.service';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { ExplorerChange, FoldersLeft } from '../../common/explorer-change';
import { Connector } from '../../connectors/connector';
import { CutPaths } from '../../common/cut-paths';
import { toExplorerItem } from './explorer-item-adapter';
import { FAKE_CAPABILITIES, fakeConnector } from '../../connectors/testing/fake-connector';
import { effectiveCapabilities } from '../../connectors/capabilities';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { ConnectionScope, WithStorage } from '../../common/connection-scope';
import { S3Object } from '../../service/dto/s3-object';
import { CurrentRowDirective } from '../../common/keyboard/current-row/current-row.directive';
import { CommandAction } from '../../common/keyboard/shortcuts';
import { PlacePermission } from '../../common/access-level';
import { FileDatePipe } from '../../common/file-date.pipe';
import { compactDate, fullDate } from '../../common/compact-date';
import { FolderDeletions } from '../../file-actions/delete-object/folder-deletions.service';
import { RenameResult } from '../../file-actions/rename/rename.service';
import { spyObj } from '../../../../../testing/spy-obj';
import type { FileCopyMoveService } from '../../file-actions/file-copy-move/file-copy-move.service';
import type { ShareDialogService } from '../../share/share-dialog.service';

/** Subscriptions are torn down via takeUntilDestroyed; this stands in for the DestroyRef Angular
 *  would inject into a component constructed by hand. */
const noopDestroyRef = { onDestroy: () => () => { } } as unknown as DestroyRef;

@Pipe({
    name: 'filesize',
    standalone: false
})
class MockFilesizePipe implements PipeTransform {
    transform(value: any) { return value; }
}

const importFromDriveStub = {
    import: vi.fn().mockReturnValue(Promise.resolve()),
} as unknown as ImportFromDriveService;

const IMPORT_FROM_DRIVE_PROVIDER = { provide: ImportFromDriveService, useValue: importFromDriveStub };

function mockActionsService(overrides: Record<string, any> = {}) {
    const noop = { result$: of() };
    return {
        delete: { changes$: of() },
        filesUpload: noop,
        copyMove: noop,
        createFolder: noop,
        searchFolder$: of(),
        changes$: of(),
        foldersLeft$: of(),
        uploadRequest$: of(),
        openFolder$: of(),
        clipboard: new ExplorerClipboardService(),
        paste: spyObj<ClipboardPasteExecutorService>('ClipboardPasteExecutorService', ['paste']),
        rename: { result$: of(), openDialog: vi.fn() },
        compare: { offer: () => null, openOffer: vi.fn() },
        ...overrides,
    };
}

// The tree-table uses PrimeNG's flex scroll (scrollHeight="flex"), so it fills
// whatever height its ancestors give it. In the app that is the `.layout-main`
// chain; a bare Karma fixture has no such ancestor, so the virtual scroller
// would resolve to zero height and render no rows at all. Give the host a
// definite height so row-level assertions have rows to look at.
function giveFixtureAHeight(fixture: ComponentFixture<S3ExplorerComponent>): void {
    (fixture.nativeElement as HTMLElement).style.height = '600px';
}

describe('S3ExplorerComponent', () => {
    let component: S3ExplorerComponent;
    let analyticsService: MockedObject<AnalyticsService>;

    beforeEach(() => {
        analyticsService = spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']);

        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: { pageAdded$: EMPTY, release: () => { }, onSort: () => { }, loadFiles: () => of([]) } },
                { provide: ActionsService, useValue: mockActionsService() },
                { provide: AnalyticsService, useValue: analyticsService },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                ExplorerNavStateService,
            ]
        });

        component = TestBed.createComponent(S3ExplorerComponent).componentInstance;
        component.s3ObjectsTreeNodes = [];
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    describe('onSort()', () => {
        it('should not track analytics event', () => {
            component.onSort({ field: 'name', order: 1 } as any);
            expect(analyticsService.trackSort).not.toHaveBeenCalled();
        });
    });

    describe('onSortClick()', () => {
        it('should track sort event for sortable column', () => {
            component.onSortClick({ field: 'name' });
            expect(analyticsService.trackSort).toHaveBeenCalledWith('name');
        });

        it('should not track sort event for non-sortable column', () => {
            component.onSortClick({ field: 'actions', notSortable: true });
            expect(analyticsService.trackSort).not.toHaveBeenCalled();
        });
    });

    describe('onNodeExpand()', () => {
        it('should track folder_expand', () => {
            component.onNodeExpand({ node: { data: {} } } as any);
            expect(analyticsService.trackFolderExpand).toHaveBeenCalled();
        });

        it('names the connector the folder is on', () => {
            component.storageDescriptor = { connectionId: 'w', rootId: 'dav', connector: 'webdav' };
            component.onNodeExpand({ node: { data: {} } } as any);
            expect(analyticsService.trackFolderExpand).toHaveBeenCalledWith('webdav');
        });
    });

    describe('onNodeCollapse()', () => {
        it('should track folder_collapse', () => {
            component.onNodeCollapse({ node: { data: {} } } as any);
            expect(analyticsService.trackFolderCollapse).toHaveBeenCalled();
        });
    });

    describe('getColumns() — lastModified header', () => {
        it('labels the column "Modified (local)" with a tooltip naming the IANA zone', () => {
            const lastModified = component.getColumns().find(c => c.field === 'lastModified');
            expect(lastModified?.header).toBe('Modified (local)');
            // The IANA zone is read from Intl at call time; assert the tooltip
            // wraps whatever the runtime reports rather than pinning a fixed zone.
            const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
            expect(lastModified?.tooltip).toBe(`Times shown in your local timezone (${tz})`);
        });
    });
});

describe('S3ExplorerComponent row text', () => {
    function createComponent(): S3ExplorerComponent {
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: { pageAdded$: EMPTY, release: () => { }, onSort: () => { }, loadFiles: () => of([]) } },
                { provide: ActionsService, useValue: mockActionsService() },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                ExplorerNavStateService,
            ]
        });
        return TestBed.createComponent(S3ExplorerComponent).componentInstance;
    }

    // The phone row has no Size or Date column, so both ride under the name.
    it('builds the phone row\'s "size · date" line', () => {
        const component = createComponent();
        const date = new Date(2024, 2, 5, 7, 8, 9);

        // Dated as the Explorer's list is.
        expect(component.metaLine({ size: 328745, lastModified: date }))
            .toBe(`328.75 kB · ${compactDate(date)}`);
        expect(component.metaLine({ lastModified: date })).toBe(compactDate(date));
    });

    it('carries the exact bytes in the Size tooltip', () => {
        const component = createComponent();

        expect(component.sizeTitle({ size: 328745 })).toBe(`${(328745).toLocaleString()} bytes`);
        expect(component.sizeTitle({ folder: true })).toBeNull();
    });

    // px, never max(px, %): Chrome's fixed table layout reads that as auto and gave all four
    // columns the same width. Name declares none and takes what the others leave.
    it('gives Type, Size and the date fixed widths, and Name the rest', () => {
        const component = createComponent();
        const widths = Object.fromEntries(component.getColumns().map(c => [c.field, c.size]));

        expect(widths['extension']).toBe('84px');
        expect(widths['size']).toBe('90px');
        expect(widths['lastModified']).toBe('176px');
        expect(widths['name']).toBeUndefined();
    });
});

describe('S3ExplorerComponent sort integration', () => {
    let fixture: ComponentFixture<S3ExplorerComponent>;
    let component: S3ExplorerComponent;
    let explorerService: MockedObject<ExplorerService>;
    let stateService: MockedObject<S3StateService>;

    // Nested on purpose: PrimeNG sorts each level separately, so only a tree with
    // children can catch the lower levels going unsorted.
    function buildNodes(): TreeNode<S3ObjectNode>[] {
        const docs: TreeNode<S3ObjectNode> = {
            expanded: true,
            data: { id: 'f1', name: 'docs', extension: 'Folder', folder: true },
        };
        docs.children = [
            { parent: docs, leaf: true, data: { id: 'c1', name: 'alpha.txt', extension: 'txt', folder: false } },
            { parent: docs, leaf: true, data: { id: 'c2', name: 'omega.txt', extension: 'txt', folder: false } },
        ];
        return [
            docs,
            { leaf: true, data: { id: 'r1', name: 'apple.txt', extension: 'txt', folder: false } },
            { leaf: true, data: { id: 'r2', name: 'zebra.txt', extension: 'txt', folder: false } },
        ];
    }

    function getRowSizes(): string[] {
        const rows = fixture.nativeElement.querySelectorAll('.p-treetable-tbody tr');
        // nth-child(4): checkbox, name, type, size.
        return Array.from(rows).map((row: HTMLElement) => row.querySelector('td:nth-child(4)')?.textContent?.trim());
    }

    function getRowNames(): string[] {
        const rows = fixture.nativeElement.querySelectorAll('.p-treetable-tbody tr');
        return Array.from(rows).map((row: HTMLElement) => 
        // nth-child(2): the first cell is the selection checkbox.
        row.querySelector('td:nth-child(2)')?.textContent?.trim()).filter(Boolean);
    }

    // Go through the header, not component.onSort(): a direct call skips
    // updateSerializedValue() and so cannot tell whether the view re-renders.
    function headerCell(field: string): HTMLElement {
        return fixture.debugElement
            .query(By.css(`th[data-testid="explorer-col-${field}"]`))
            .nativeElement;
    }

    function clickHeader(field: string): void {
        headerCell(field).click();
        fixture.detectChanges();
    }

    beforeEach(() => {
        // Delegate to a real ExplorerService so the ordering is the production
        // comparator, while the spy still counts calls.
        const realExplorerService = new ExplorerService(fakeRegistry(fakeConnector()), spyObj<S3StateService>('S3StateService', ['isPathExpanded']));
        explorerService = spyObj<ExplorerService>('ExplorerService', ['onSort', 'loadFiles', 'release'], { pageAdded$: EMPTY });
        explorerService.onSort.mockImplementation((event: any) => realExplorerService.onSort(event));
        stateService = spyObj<S3StateService>('S3StateService', ['saveExpandedPath', 'removeExpandedPath']);

        TestBed.configureTestingModule({
            imports: [CommonModule, TreeTableModule],
            declarations: [S3ExplorerComponent, FileDatePipe, MockFilesizePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: stateService },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: explorerService },
                { provide: ActionsService, useValue: mockActionsService() },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                ExplorerNavStateService,
            ]
        });

        fixture = TestBed.createComponent(S3ExplorerComponent);
        component = fixture.componentInstance;
        vi.spyOn(component, 'setVirtualScrollItemSize').mockImplementation(() => undefined);
        giveFixtureAHeight(fixture);
    });

    it('sorts every level of the tree and re-renders the rows', () => {
        component.s3ObjectsTreeNodes = buildNodes();
        fixture.detectChanges();
        expect(getRowNames()).toEqual(['docs', 'alpha.txt', 'omega.txt', 'apple.txt', 'zebra.txt']);

        // First click is ascending, which the seeded order already matches; the
        // second flips to descending, sinking the folder and reversing both levels.
        clickHeader('name');
        clickHeader('name');

        expect(getRowNames()).toEqual(['zebra.txt', 'apple.txt', 'docs', 'omega.txt', 'alpha.txt']);
    });

    // The service answers an expand with the same root array, its folder now holding children.
    // Only a new [value] makes the tree-table apply the active sort to them.
    it('applies the active sort to a folder expanded after sorting', () => {
        const nodes = buildNodes();
        const docs = nodes[0];
        const children = docs.children;
        docs.children = [];
        docs.expanded = false;
        component.s3ObjectsTreeNodes = nodes;
        fixture.detectChanges();
        clickHeader('name');
        clickHeader('name');
        expect(getRowNames()).toEqual(['zebra.txt', 'apple.txt', 'docs']);

        explorerService.loadFiles.mockImplementation(() => {
            docs.children = [...children];
            docs.expanded = true;
            return of(component.s3ObjectsTreeNodes);
        });
        component.onNodeExpand({ node: docs } as any);
        fixture.detectChanges();

        expect(getRowNames()).toEqual(['zebra.txt', 'apple.txt', 'docs', 'omega.txt', 'alpha.txt']);
    });

    // A transfer to another scope of the same bucket is not this pane's business. Showing
    // it would put a row here whose address had to be invented under this scope, and every
    // action on that row — delete most of all — would aim at whatever really lives there.
    it('ignores a transfer that landed outside the scope it is showing', () => {
        const scoped = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' } as any;
        component.storageDescriptor = scoped;
        const real = new ExplorerService(fakeRegistry(fakeConnector()), spyObj<S3StateService>('S3StateService', ['isPathExpanded']));
        component.treeRoot = { data: { id: 'team/docs/', name: '' }, children: [] } as any;
        (component as any).explorerService = real;

        component.onFileCopiedMoved({
            moved: false,
            destination: { connectionId: 'c', rootId: 'b', rootPrefix: 'other/' },
            destinationObject: { bucket: 'b', key: 'other/x.txt', size: 1, lastModified: '' },
        } as any);

        expect(component.treeRoot.children.length).toBe(0);
    });

    // The pane can widen while a transfer is in flight. What decides the row is whether the
    // key lives in the tree on screen, not whether the scopes were spelled the same way.
    it('takes a transfer whose key is inside a scope it has since widened to', () => {
        component.storageDescriptor = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' } as any;
        const real = new ExplorerService(fakeRegistry(fakeConnector()), spyObj<S3StateService>('S3StateService', ['isPathExpanded']));
        component.treeRoot = { data: { id: 'team/', name: '' }, children: [] } as any;
        (component as any).explorerService = real;

        component.onFileCopiedMoved({
            moved: false,
            destination: { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' },
            destinationObject: { bucket: 'b', key: 'team/docs/x.txt', size: 1, lastModified: '' },
        } as any);

        expect(component.treeRoot.children[0].data.id).toBe('team/docs/');
    });

    // A row's address is its selection key, and an upload can change one: uploading an
    // object 'notes' into a folder that already holds a subfolder 'notes/' reuses that row
    // by name and turns it into a file. The node object is the same one the user ticked,
    // so the selection has to follow it rather than keep the address it was ticked under.
    it('keeps a row selected when an upload changes its address', () => {
        const sd = { connectionId: 'c', rootId: 'b' } as any;
        component.storageDescriptor = sd;
        const real = new ExplorerService(fakeRegistry(fakeConnector()), spyObj<S3StateService>('S3StateService', ['isPathExpanded']));
        component.treeRoot = { data: { id: '', name: '' }, children: [] } as any;
        real.buildTree(sd, component.treeRoot, [
            { bucket: 'b', key: 'notes/a.txt', size: 1, lastModified: '' } as any,
        ]);
        (component as any).explorerService = real;
        const notes = component.treeRoot.children[0];
        component.onSelectionChange([notes]);

        component.onFileUploaded({ bucket: 'b', key: 'notes', size: 1, lastModified: '' } as any);

        expect(component.isSelected(notes)).toBe(true);
        expect(component.selectedNodes.length).toBe(1);
    });

    // Covers the whole chain a listing's date travels: buildTree copying it onto the
    // node, and the template rendering it through the fileDate pipe. Both links are
    // otherwise mutation-invisible — deleting either leaves a blank Date column with
    // the entire unit suite green.
    it('renders a listing date through buildTree and the fileDate pipe', () => {
        const sd = { connectionId: 'c', rootId: 'b' } as any;
        const treeRoot: any = { data: { id: '', name: '' }, children: [] };
        // Built from an S3Object rather than assigned onto the node, so the
        // listing -> node mapping is under test too.
        const realExplorerService = new ExplorerService(fakeRegistry(fakeConnector()), spyObj<S3StateService>('S3StateService', ['isPathExpanded']));
        component.s3ObjectsTreeNodes = realExplorerService.buildTree(sd, treeRoot, [
            // No trailing Z: parsed as local time, so the expectation holds in any zone.
            { bucket: 'b', key: 'apple.txt', size: 1, lastModified: '2026-01-05T09:07:03' },
        ]);
        fixture.detectChanges();

        const cell = fixture.nativeElement
            .querySelector('[data-testid="explorer-cell-date-apple.txt"]');
        // One date format for every list, the full timestamp in the tooltip.
        expect(cell?.textContent?.trim()).toBe(compactDate('2026-01-05T09:07:03'));
        expect(cell?.getAttribute('title')).toBe(fullDate('2026-01-05T09:07:03'));
    });

    // Covers the whole chain a listing's size travels: the row landing on the node and
    // the template reading it back. Both links are otherwise mutation-invisible —
    // dropping either leaves a blank Size column with the entire unit suite green.
    it('renders a listing size through loadFiles and the Size column', () => {
        const sd = { connectionId: 'c', rootId: 'b' } as any;
        const treeRoot: any = { data: { id: '', name: '' }, children: [] };
        const connector = fakeConnector();
        connector.listItems.mockReturnValue(of({ rows: [{
                    id: 'apple.txt', parentId: '', name: 'apple.txt', displayPath: 'apple.txt',
                    isFolder: false, extension: 'txt', size: 4096,
                }] }));
        const real = new ExplorerService(fakeRegistry(connector), spyObj<S3StateService>('S3StateService', ['isPathExpanded']));
        real.loadFiles(sd, treeRoot, treeRoot).subscribe(nodes => {
            component.s3ObjectsTreeNodes = nodes;
        });
        fixture.detectChanges();

        expect(getRowSizes()).toEqual(['4.1 kB']);
    });

    it('does not sort when the blank actions header is clicked', () => {
        component.s3ObjectsTreeNodes = buildNodes();
        fixture.detectChanges();

        clickHeader('actions');

        // The click never reordered anything, but it pinned sortField, making every
        // later [value] change pay for a full recursive sort.
        expect(explorerService.onSort).not.toHaveBeenCalled();
    });

    it('does not present the blank actions header as sortable', () => {
        component.s3ObjectsTreeNodes = buildNodes();
        fixture.detectChanges();

        expect(headerCell('actions').classList).not.toContain('p-sortable-column');
        // Keyboard users would otherwise tab onto a header that does nothing.
        expect(headerCell('actions').getAttribute('tabindex')).toBeNull();
        expect(headerCell('name').classList).toContain('p-sortable-column');
    });

    it('does not re-sort on every subsequent change-detection pass', () => {
        component.s3ObjectsTreeNodes = buildNodes();
        fixture.detectChanges();

        // Counted before the first pass, so even a single extra [value] dirty counts.
        headerCell('name').click();
        const callsForOneSort = vi.mocked(explorerService.onSort).mock.calls.length;
        expect(callsForOneSort).toBeGreaterThan(0);

        // Re-dirtying [value] in the handler would re-sort on each of these.
        fixture.detectChanges();
        fixture.detectChanges();

        expect(vi.mocked(explorerService.onSort).mock.calls.length).toBe(callsForOneSort);
    });

    // What is stored goes back out as a listing prefix on the next reload, so it has to
    // be the row's address: the joined labels are a different string on a scoped
    // connection and carry no trailing slash on any.
    it('persists an expanded folder by its address', () => {
        explorerService.loadFiles.mockReturnValue(of([]));
        const docs = buildNodes()[0];

        component.onNodeExpand({ node: docs } as any);

        expect(stateService.saveExpandedPath).toHaveBeenCalledWith(component.storageDescriptor, 'f1');
    });

    it('forgets a collapsed folder by the same address', () => {
        const docs = buildNodes()[0];

        component.onNodeCollapse({ node: docs } as any);

        expect(stateService.removeExpandedPath).toHaveBeenCalledWith(component.storageDescriptor, 'f1');
    });

    // The archive row is filed under its key, but remembered open under the id its contents
    // list under: the restore lists by what it remembered.
    it('remembers an archive open and shut by the id its contents list under', () => {
        explorerService.loadFiles.mockReturnValue(of([]));
        const zip = { data: { id: 'a.zip', name: 'a.zip', folder: false, contentsId: 'a.zip!/' } };

        component.onNodeExpand({ node: zip } as any);
        component.onNodeCollapse({ node: zip } as any);

        expect(stateService.saveExpandedPath).toHaveBeenCalledWith(component.storageDescriptor, 'a.zip!/');
        expect(stateService.removeExpandedPath).toHaveBeenCalledWith(component.storageDescriptor, 'a.zip!/');
    });

    // Gates writes inside the archive on its contents' level, not on the archive row's own.
    it('reads the level inside an archive for the rows it holds', () => {
        const zip = { data: { id: 'a.zip', folder: false, contentsId: 'a.zip!/', permission: 'FULL', contentsPermission: 'READ' } };
        const entry = { parent: zip, data: { id: 'a.zip!/x.txt', folder: false } };

        expect(component.parentPermissionOf(entry as any)).toBe('READ');
        expect(component.containingPermissionOf(entry as any)).toBe('READ');
    });

    // Enter on it expands it, as on a folder, instead of opening the archive as a file.
    it('lets the keyboard expand an archive', () => {
        const zip = { data: { id: 'a.zip', folder: false, contentsId: 'a.zip!/' } } as any;

        expect(component.keyboardHost.tree.isFolder(zip)).toBe(true);
        expect(component.keyboardHost.tree.isFolder({ data: { id: 'a.txt', folder: false } } as any)).toBe(false);
    });
});

describe('onShareSelected routing', () => {
    let component: S3ExplorerComponent;
    let fileActionServiceSpy: any;
    let messageServiceSpy: MockedObject<MessageService>;
    let confirmationServiceSpy: MockedObject<ConfirmationService>;

    function objectNode(key: string): any {
        return { data: { id: key, folder: false, name: key.split('/').pop() } };
    }
    function folderNode(name: string): any {
        return { data: { id: name + '/', folder: true, name } };
    }

    beforeEach(() => {
        fileActionServiceSpy = mockActionsService({
            share: spyObj<ShareDialogService>('ShareDialogService', ['open']),
            viewEdit: {},
            downloadFile: {},
            delete: { changes$: of(), delete: vi.fn() },
        });

        messageServiceSpy = spyObj<MessageService>('MessageService', ['add']);
        confirmationServiceSpy = spyObj<ConfirmationService>('ConfirmationService', ['confirm']);

        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: { pageAdded$: EMPTY, release: () => { }, onSort: () => { }, loadFiles: () => of([]) } },
                { provide: ActionsService, useValue: fileActionServiceSpy },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: messageServiceSpy },
                { provide: ConfirmationService, useValue: confirmationServiceSpy },
                ExplorerNavStateService,
            ]
        });

        component = TestBed.createComponent(S3ExplorerComponent).componentInstance;
        component.storageDescriptor = { connectionId: 'c', rootId: 'b' } as any;
    });

    describe('import from Drive', () => {

        beforeEach(() => { (importFromDriveStub.import as Mock).mockClear(); });

        // This view has no row standing for the bucket root, so the toolbar is the only
        // way to import into it.
        it('imports into the bucket root when nothing is selected', () => {
            component.selectedNodes = [];

            component.onImportFromDrive();

            expect(importFromDriveStub.import).toHaveBeenCalledWith(component.storageDescriptor, component.scopeRootId);
        });

        // The same target Upload, Create folder and Paste resolve through: a folder row's
        // own id, and for a file row the folder it sits in.
        it('imports into the selected folder', () => {
            component.selectedNodes = [
                { data: { id: 'invoices/', name: 'invoices', folder: true } } as any
            ];

            component.onImportFromDrive();

            expect(importFromDriveStub.import)
                .toHaveBeenCalledWith(component.storageDescriptor, 'invoices/');
        });
    });

    it('hands the whole selection, folders included, to the Share dialog', () => {
        component.onSelectionChange([folderNode('f'), objectNode('a.pdf'), objectNode('b.csv')]);
        component.onShareSelected();
        expect(fileActionServiceSpy.share.open).toHaveBeenCalledTimes(1);
        expect(fileActionServiceSpy.share.open).toHaveBeenCalledWith(component.storageDescriptor, [
            expect.objectContaining({ id: 'f/', isFolder: true }),
            expect.objectContaining({ id: 'a.pdf', isFolder: false }),
            expect.objectContaining({ id: 'b.csv', isFolder: false }),
        ]);
        expect(confirmationServiceSpy.confirm).not.toHaveBeenCalled();
    });

    it('warns instead of dispatching when Delete is pressed with nothing selected', () => {
        component.selectedNodes = [];

        component.deleteItems(component.selectedItems);

        expect(fileActionServiceSpy.delete.delete).not.toHaveBeenCalled();
        expect(messageServiceSpy.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn' }));
    });
});

describe('S3ExplorerComponent clipboard toolbar actions', () => {
    let component: S3ExplorerComponent;
    let messageServiceSpy: MockedObject<MessageService>;
    let clipboardService: ExplorerClipboardService;
    let pasteExecutorSpy: MockedObject<ClipboardPasteExecutorService>;

    const sd = { connectionId: 'c', rootId: 'b' } as any;

    // A row carries its own address, and reaches the folder it sits in through its
    // parent's.
    function objectNode(key: string): any {
        return {
            parent: { data: { id: parentOf(key), name: '', folder: true } },
            data: { id: key, folder: false, name: key.split('/').pop() },
        };
    }

    function folderNode(name: string): any {
        return {
            parent: { data: { id: '', name: '', folder: true } },
            data: { id: name + '/', folder: true, name },
        };
    }

    function file(key: string): any {
        return { id: key, parentId: parentOf(key), displayPath: key, name: key.split('/').pop(), isFolder: false, extension: 'txt' };
    }

    beforeEach(() => {
        messageServiceSpy = spyObj<MessageService>('MessageService', ['add']);
        clipboardService = new ExplorerClipboardService();
        pasteExecutorSpy = spyObj<ClipboardPasteExecutorService>('ClipboardPasteExecutorService', ['paste']);

        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: { pageAdded$: EMPTY, release: () => { }, onSort: () => { }, loadFiles: () => of([]), loadExpandedNodeFiles: () => of([]) } },
                { provide: ActionsService, useValue: mockActionsService({ clipboard: clipboardService, paste: pasteExecutorSpy }) },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: messageServiceSpy },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: ConnectorRegistry, useValue: fakeRegistry(fakeConnector()) },
                ExplorerNavStateService,
            ]
        });

        component = TestBed.createComponent(S3ExplorerComponent).componentInstance;
        component.storageDescriptor = sd;
    });

    it('warns instead of copying when nothing is selected', () => {
        component.selectedNodes = [];

        component.copyItems(component.selectedItems);

        expect(messageServiceSpy.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn' }));
        expect(clipboardService.contents).toBeNull();
    });

    it('warns instead of cutting when nothing is selected', () => {
        component.selectedNodes = [];

        component.cutItems(component.selectedItems);

        expect(messageServiceSpy.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn' }));
        expect(clipboardService.contents).toBeNull();
    });

    it('copies the selection onto the clipboard', () => {
        component.onSelectionChange([objectNode('a.txt'), objectNode('b.txt')]);

        component.copyItems(component.selectedItems);

        expect(clipboardService.contents?.action).toBe('copy');
        expect(clipboardService.contents?.items.map(i => i.id)).toEqual(['a.txt', 'b.txt']);
    });

    it('cuts the selection onto the clipboard', () => {
        component.onSelectionChange([objectNode('a.txt')]);

        component.cutItems(component.selectedItems);

        expect(clipboardService.contents?.action).toBe('move');
        expect(clipboardService.contents?.items.map(i => i.id)).toEqual(['a.txt']);
    });

    it('pastes into the folder containing the first selected node', () => {
        component.onSelectionChange([objectNode('docs/a.txt')]);

        component.onPasteSelected();

        expect(pasteExecutorSpy.paste).toHaveBeenCalledWith({ storageDescriptor: sd, prefix: 'docs/' });
    });

    it('pastes into the bucket root when nothing is selected', () => {
        component.onSelectionChange([]);

        component.onPasteSelected();

        expect(pasteExecutorSpy.paste).toHaveBeenCalledWith({ storageDescriptor: sd, prefix: '' });
    });

    // The prefix reaches the executor ABSOLUTE: containingPrefix returns an id.
    it('sends the absolute prefix on a scoped connection', () => {
        component.storageDescriptor = { connectionId: 'c', rootId: 'b', rootPrefix: 'scope/' };
        // A row id is the ABSOLUTE key; relative and absolute must not coincide here,
        // or the test cannot see the two key spaces diverge.
        component.onSelectionChange([objectNode('scope/docs/a.txt')]);

        component.onPasteSelected();

        expect(vi.mocked(pasteExecutorSpy.paste).mock.lastCall[0].prefix).toBe('scope/docs/');
    });

    it('dims a row held as a cut', () => {
        component.ngOnInit();
        TestBed.inject(ExplorerNavStateService).setStorageDescriptor(sd);

        clipboardService.set(sd, [file('a/x.txt')], 'move');

        expect(component.cutPaths.covers('a/x.txt')).toBe(true);
    });

    // Anchored at scopeRootId, not '': ancestors() starts at the scope root, and a
    // chain rooted higher never matches a scoped pane's.
    it('derives a drop-target chain that matches the connector', () => {
        component.storageDescriptor = { ...sd, rootPrefix: 'team/docs/' };

        expect(component.dropTargetPathOf(objectNode('team/docs/a/b/x.txt')))
            .toEqual(['team/docs/', 'team/docs/a/', 'team/docs/a/b/']);
    });

    // The template calls this per row per change-detection cycle.
    it('hands a node the same chain on every call', () => {
        component.storageDescriptor = { ...sd, rootPrefix: 'team/docs/' };
        const node = objectNode('team/docs/a/b/x.txt');

        expect(component.dropTargetPathOf(node)).toBe(component.dropTargetPathOf(node));
    });

    // Rows under different folders must not share an entry. A constant key, or one
    // reading a field these fixtures leave undefined, passes every other test here.
    it('gives rows under different folders their own chains', () => {
        component.storageDescriptor = sd;

        expect(component.dropTargetPathOf(objectNode('a/b/x.txt'))).toEqual(['', 'a/', 'a/b/']);
        expect(component.dropTargetPathOf(objectNode('c/y.txt'))).toEqual(['', 'c/']);
    });

    // The node keeps its identity when buildTree converts it from folder to file in
    // place, so a chain cached against the node itself would survive the change.
    it('gives a folder and a file of the same name different chains', () => {
        component.storageDescriptor = sd;

        expect(component.dropTargetPathOf(folderNode('docs'))).toEqual(['', 'docs/']);
        expect(component.dropTargetPathOf(objectNode('docs'))).toEqual(['']);
    });

    it('rebuilds chains when the scope root moves', () => {
        const node = objectNode('team/docs/a/b/x.txt');
        component.storageDescriptor = { ...sd, rootPrefix: 'team/docs/' };
        component.dropTargetPathOf(node);

        component.storageDescriptor = sd;

        expect(component.dropTargetPathOf(node))
            .toEqual(['', 'team/', 'team/docs/', 'team/docs/a/', 'team/docs/a/b/']);
    });

    // NO_ERRORS_SCHEMA stubs <p-treeTable>, so the is-cut BINDING cannot be asserted
    // here as the folder tree's is. Cover what the binding is handed instead.
    it('dims a cut row when the clipboard holds its id', () => {
        component.storageDescriptor = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' };
        const invoices = { data: { id: 'team/docs/invoices/', name: 'invoices', folder: true } } as any;
        const march = { parent: invoices, data: { id: 'team/docs/invoices/march.pdf',
                name: 'march.pdf', folder: false } } as any;

        component.cutPaths = new CutPaths([toExplorerItem(march, component.storageDescriptor)]);

        expect(component.cutPathOf(march)).toBe('team/docs/invoices/march.pdf');
        expect(component.cutPaths.covers(component.cutPathOf(march))).toBe(true);
        expect(component.cutPaths.covers(component.cutPathOf(invoices)), 'a folder alongside the cut file is not going with it').toBe(false);
    });

    // A held folder dims its contents, and a folder row's id carries a trailing
    // slash the clipboard's does not.
    it('dims a row inside a cut folder', () => {
        component.storageDescriptor = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' };
        const invoices = { data: { id: 'team/docs/invoices/', name: 'invoices', folder: true } } as any;
        const march = { parent: invoices, data: { id: 'team/docs/invoices/march.pdf',
                name: 'march.pdf', folder: false } } as any;

        component.cutPaths = new CutPaths([toExplorerItem(invoices, component.storageDescriptor)]);

        // CutPaths keys a folder without its trailing slash, so handing it the row's own
        // address unchanged would miss the exact match and lean on the ancestor scan.
        expect(component.cutPathOf(invoices)).toBe('team/docs/invoices');
        expect(component.cutPaths.covers(component.cutPathOf(invoices))).toBe(true);
        expect(component.cutPaths.covers(component.cutPathOf(march))).toBe(true);
    });

    it('explains a rename the parent folder will not take', () => {
        const node: any = {
            parent: { data: { id: 'a/', folder: true, name: 'a', permission: 'READ' } },
            data: { id: 'a/x.txt', folder: false, name: 'x.txt', permission: 'FULL' },
        };
        component.onSelectionChange([node]);

        expect(component.renameDenyReason).toBe('You have read only access to the folder it is in');
    });

    it('reads a top-level row\'s parent level from the scope root', () => {
        component.treeRoot = { data: { id: '', name: '', folder: true, permission: 'READ' }, children: [] } as any;
        const node: any = {
            parent: component.treeRoot,
            data: { id: 'x.txt', folder: false, name: 'x.txt', permission: 'FULL' },
        };
        component.onSelectionChange([node]);

        expect(component.renameDenyReason).toBe('You have read only access to the folder it is in');
    });

    it('opens the rename dialog for the one selected row', () => {
        component.onSelectionChange([objectNode('a/x.txt')]);
        const actions = TestBed.inject(ActionsService) as any;

        component.rename(component.selectedItems);

        expect(actions.rename.openDialog).toHaveBeenCalledWith({
            storageDescriptor: sd, item: expect.objectContaining({ id: 'a/x.txt' }),
        });
    });
});

describe('S3ExplorerComponent load error handling', () => {
    let component: S3ExplorerComponent;
    let explorerServiceSpy: MockedObject<ExplorerService>;
    let messageServiceSpy: MockedObject<MessageService>;

    beforeEach(() => {
        explorerServiceSpy = spyObj<ExplorerService>('ExplorerService', ['loadExpandedNodeFiles', 'loadFiles', 'onSort', 'release', 'findNode'], { pageAdded$: EMPTY });
        messageServiceSpy = spyObj<MessageService>('MessageService', ['add']);

        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: explorerServiceSpy },
                { provide: ActionsService, useValue: mockActionsService() },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: messageServiceSpy },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                ExplorerNavStateService,
            ]
        });

        component = TestBed.createComponent(S3ExplorerComponent).componentInstance;
        component.storageDescriptor = { connectionId: 'cid', rootId: 'b' } as any;
    });

    // T2: a failed listing used to leave an empty tree under "Your bucket is currently empty"
    // and an upload offer, with the failure in a toast. It reads as data gone.
    it('shows a failed root listing in place of the empty state, not in a toast', () => {
        explorerServiceSpy.loadExpandedNodeFiles.mockReturnValue(throwError(() => ({ name: 'HostNameError' })));
        component.showSpinner = true;
        component.loadFiles();
        expect(component.showSpinner).toBe(false);
        expect(component.loadError?.cause).toBe('network');
        expect(messageServiceSpy.add).not.toHaveBeenCalled();
    });

    it('forgets the failure once the listing succeeds', () => {
        explorerServiceSpy.loadExpandedNodeFiles.mockReturnValue(throwError(() => ({ name: 'HostNameError' })));
        component.loadFiles();
        expect(component.loadError).not.toBeNull();

        explorerServiceSpy.loadExpandedNodeFiles.mockReturnValue(of([]));
        explorerServiceSpy.loadFiles.mockReturnValue(of([]));
        component.loadFiles();

        expect(component.loadError).toBeNull();
    });

    // The tree keeps its rows, so there is no empty state to say it in.
    it('clears the spinner and toasts the cause when a node-expand load fails', () => {
        component.treeRoot = { data: { name: '' }, children: [] };
        component.s3ObjectsTreeNodes = [{ data: { id: 'a/', name: 'a', folder: true } }];
        explorerServiceSpy.loadFiles.mockReturnValue(throwError(() => ({ name: 'HostNameError' })));
        component.showSpinner = true;
        component.onNodeExpand({ node: { data: {} } } as any);
        expect(component.showSpinner).toBe(false);
        expect(component.loadError).toBeNull();
        expect(messageServiceSpy.add).toHaveBeenCalledTimes(1);
        expect(messageServiceSpy.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error', summary: expect.stringContaining('Could not reach the storage') }));
    });
});

describe('S3ExplorerComponent re-listing a restored folder', () => {
    let component: S3ExplorerComponent;
    let explorerServiceSpy: MockedObject<ExplorerService>;

    beforeEach(() => {
        explorerServiceSpy = spyObj<ExplorerService>('ExplorerService', ['loadFiles', 'onSort', 'release', 'findNode'], { pageAdded$: EMPTY });
        explorerServiceSpy.loadFiles.mockReturnValue(of([]));
        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: explorerServiceSpy },
                { provide: ActionsService, useValue: mockActionsService() },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                ExplorerNavStateService,
            ]
        });
        component = TestBed.createComponent(S3ExplorerComponent).componentInstance;
        component.storageDescriptor = { connectionId: 'cid', rootId: 'b' } as any;
        component.treeRoot = { data: { id: '', name: '' }, children: [] };
        TestBed.inject(ExplorerNavStateService).setShowDeleted(true);
    });

    it('lists an open folder again, from its history, so its rows lose the Deleted tag', () => {
        const folder = { data: { id: 'old/', name: 'old', folder: true }, expanded: true, children: [] };
        explorerServiceSpy.findNode.mockReturnValue(folder as any);
        (component as any).relistLoaded('old/');
        expect(explorerServiceSpy.loadFiles).toHaveBeenCalledWith(component.storageDescriptor, component.treeRoot, folder, { includeDeleted: true });
    });

    it('leaves a closed folder for its next opening', () => {
        explorerServiceSpy.findNode.mockReturnValue({ data: { id: 'old/', name: 'old', folder: true }, children: [] } as any);
        (component as any).relistLoaded('old/');
        expect(explorerServiceSpy.loadFiles).not.toHaveBeenCalled();
    });
});

describe('S3ExplorerComponent template binding contract', () => {
    let fixture: ComponentFixture<S3ExplorerComponent>;
    let component: S3ExplorerComponent;
    let s3: ReturnType<typeof fakeConnector>;

    beforeEach(() => {
        s3 = fakeConnector();
        TestBed.configureTestingModule({
            imports: [CommonModule, FormsModule, SelectModule, TreeTableModule, CheckboxModule, ButtonModule, TooltipModule],
            declarations: [
                S3ExplorerComponent,
                ListingStatusComponent,
                FileDatePipe,
                FileDropAreaDirective,
                CurrentRowDirective,
                RowActionRevealDirective,
                ExpandNameOnHoverDirective,
                ResizeWithoutSortDirective,
                MockFilesizePipe
            ],
            schemas: [CUSTOM_ELEMENTS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                S3StateService, { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: LayoutService, useValue: { isMobile: () => false, config: { colorScheme: 'dark' }, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: { pageAdded$: EMPTY, release: () => { }, onSort: () => { }, loadFiles: () => of([]) } },
                { provide: ActionsService, useValue: mockActionsService({
                        share: {},
                        viewEdit: {},
                        downloadFile: {},
                        copyMove: {
                            ...spyObj<FileCopyMoveService>('FileCopyMoveService', ['copyMove', 'copyMoveChecked']),
                            result$: of(),
                        },
                    }) },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', [
                    'trackSort', 'trackFolderExpand', 'trackFolderCollapse', 'trackExplorerConnectionSelected',
                    'trackExplorerBucketSelected', 'trackFirstBucketListed'
                ]) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: DynamicS3ConnectionService, useValue: { getConnections: () => of([]), getBuckets: () => of([]) } },
                { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => null } } } },
                { provide: Router, useValue: { navigate: () => { } } },
                { provide: OnboardingStateService, useValue: { isFirstBucketListed: () => Promise.resolve(true), markFirstBucketListed: () => Promise.resolve() } },
                // BucketSelectorComponent (declared as a real child here) now injects HostAccessService.
                { provide: HostAccessService, useValue: { ensureFor: () => Promise.resolve(true), isGranted: () => Promise.resolve(true) } },
                { provide: ConnectorRegistry, useValue: fakeRegistry(s3) },
                ExplorerNavStateService,
            ]
        });

        fixture = TestBed.createComponent(S3ExplorerComponent);
        component = fixture.componentInstance;
        vi.spyOn(component, 'setVirtualScrollItemSize').mockImplementation(() => undefined);
        giveFixtureAHeight(fixture);
        component.s3ObjectsTreeNodes = [
            { data: { id: '1', name: 'file1', extension: 'txt', folder: false } as S3ObjectNode }
        ];
    });

    it('binds (uploadingFileDrop) on a tree row to uploadFilesTo, once the drop is read', async () => {
        vi.spyOn(component, 'uploadFilesTo').mockImplementation(() => undefined);
        fixture.detectChanges();

        const directive = fixture.debugElement.query(By.directive(FileDropAreaDirective)).injector.get(FileDropAreaDirective);
        const handles: FileHandle[] = [new FileHandle('', new File(['x'], 'a.txt'))];
        directive.uploadingFileDrop.emit(Promise.resolve(handles));
        await Promise.resolve();

        expect(component.uploadFilesTo).toHaveBeenCalled();
        const args = vi.mocked((component.uploadFilesTo as Mock)).mock.lastCall;
        expect(args[0]).toBe(handles);
    });

    // A row menu's Upload opens this dialog on its folder; the files picked there go to it.
    it('uploads the files picked in the upload dialog into the folder it was opened on', () => {
        vi.spyOn(component, 'uploadFilesTo').mockImplementation(() => undefined);
        component.uploadTargetPrefix = 'docs/';
        component.uploadDialogVisible = true;
        fixture.detectChanges();

        const handles: FileHandle[] = [new FileHandle('', new File(['x'], 'a.txt'))];
        fixture.debugElement.query(By.css('[data-testid="upload-dialog"] app-file-uploader'))
            .triggerEventHandler('filesSelectEventEmitter', handles);

        expect(component.uploadFilesTo).toHaveBeenCalledWith(handles, 'docs/');
    });

    it('binds (existingFileDrop) on a tree row to copyMoveFiles', () => {
        vi.spyOn(component, 'copyMoveFiles').mockImplementation(() => undefined);
        fixture.detectChanges();

        const directive = fixture.debugElement.query(By.directive(FileDropAreaDirective)).injector.get(FileDropAreaDirective);
        const drop: ExistingFileDrop = {
            handle: { sourceItem: { id: 'x.txt', parentId: parentOf('x.txt'), displayPath: 'x.txt', name: 'x.txt', isFolder: false, extension: 'txt' }, action: 'move' },
            source: { connectionId: 'c', rootId: 'b' },
        };
        directive.existingFileDrop.emit(drop);

        expect(component.copyMoveFiles).toHaveBeenCalled();
        const args = vi.mocked((component.copyMoveFiles as Mock)).mock.lastCall;
        expect(args[0]).toBe(drop);
    });

    // Scoped, so the rootless drop (destinationNode null) has to land on the scope
    // root rather than the bucket root it would write outside the scope.
    it('transfers out of the storage the drag came from', () => {
        const sd = { connectionId: 'here', rootId: 'here-bucket', rootPrefix: 'team/' };
        component.storageDescriptor = sd as any;
        const source = { connectionId: 'other-conn', rootId: 'other-bucket' };

        void component.copyMoveFiles({ handle: { sourceItem: { id: 'x.txt', parentId: '', displayPath: 'x.txt', name: 'x.txt', isFolder: false, extension: 'txt' }, action: 'copy' }, source }, null);

        const [descriptor] = vi.mocked((TestBed.inject(ActionsService) as any).copyMove.copyMoveChecked).mock.lastCall[0];
        expect(descriptor.sourceStorageDescriptor).toBe(source);
        expect(descriptor.destinationStorageDescriptor).toEqual(sd);
        expect(descriptor.destinationPrefix).toBe('team/');
    });

    // The destination connector caches a client per batch id; a drop that never frees
    // it strands one client per dragged item for the rest of the session.
    it('releases the batch it created, but not before the transfer finishes', async () => {
        const sd = { connectionId: 'here', rootId: 'here-bucket', rootPrefix: 'team/' };
        component.storageDescriptor = sd as any;
        const source = { connectionId: 'other-conn', rootId: 'other-bucket' };
        const copyMove = (TestBed.inject(ActionsService) as any).copyMove.copyMoveChecked;
        // Settled by hand: a spy that answers immediately cannot tell an awaited
        // transfer from an unawaited one, and releasing early frees a client mid-upload.
        let finish: () => void;
        copyMove.mockReturnValue(new Promise<boolean[]>(r => finish = () => r([true])));

        const drop = component.copyMoveFiles({ handle: { sourceItem: { id: 'x.txt', parentId: '', displayPath: 'x.txt', name: 'x.txt', isFolder: false, extension: 'txt' }, action: 'copy' }, source }, null);
        await Promise.resolve();
        expect(s3.releaseBatch).not.toHaveBeenCalled();

        finish();
        await drop;

        expect(s3.releaseBatch).toHaveBeenCalledTimes(1);

        expect(s3.releaseBatch).toHaveBeenCalledWith(vi.mocked(copyMove).mock.lastCall[0][0].batchId);
    });

    it('accepts a dropped item on the empty-bucket row', () => {
        vi.spyOn(component, 'copyMoveFiles').mockImplementation(() => undefined);
        fixture.detectChanges();
        component.storageDescriptor = { connectionId: 'c', rootId: 'b' } as any;
        component.s3ObjectsTreeNodes = [];
        fixture.detectChanges();

        const area = fixture.debugElement.query(By.directive(FileDropAreaDirective));
        expect(area, 'the empty row must be a drop area').not.toBeNull();
        const directive = area.injector.get(FileDropAreaDirective);
        expect(directive.dropTargetPath).toEqual(['']);
        // Unbound, this row's destination reads as unknown and every cross-window drop
        // onto an empty bucket is refused as "already in this folder".
        expect(directive.storageDescriptor).toEqual({ connectionId: 'c', rootId: 'b' } as any);

        const drop: ExistingFileDrop = {
            handle: { sourceItem: { id: 'x.txt', parentId: '', displayPath: 'x.txt', name: 'x.txt', isFolder: false, extension: 'txt' }, action: 'copy' },
            source: { connectionId: 'x', rootId: 'y' },
        };
        directive.existingFileDrop.emit(drop);

        expect(component.copyMoveFiles).toHaveBeenCalledWith(drop, null);
    });

    // A row's own level decides its drop area; the connection's is only the fallback, and
    // an unbound one silently makes every restricted row accept drops again.
    it('gives a row drop area the connection level to fall back on', () => {
        fixture.detectChanges();
        component.storageDescriptor = { connectionId: 'c', rootId: 'b', permission: 'READ' } as any;
        fixture.detectChanges();

        const directive = fixture.debugElement
            .query(By.directive(FileDropAreaDirective)).injector.get(FileDropAreaDirective);
        expect(directive.connectionPermission).toBe('READ');
    });

    // The empty row bound no destination at all, so a drop on an empty read-only scope root
    // was accepted by the connection maximum and 403'd.
    it('gives the empty-bucket drop row the level stamped on the scope root', () => {
        fixture.detectChanges();
        component.storageDescriptor = { connectionId: 'c', rootId: 'b', permission: 'FULL' } as any;
        component.treeRoot = { data: { name: '', folder: true, permission: 'READ' } } as any;
        component.s3ObjectsTreeNodes = [];
        fixture.detectChanges();

        const directive = fixture.debugElement
            .query(By.directive(FileDropAreaDirective)).injector.get(FileDropAreaDirective);
        expect(directive.destinationPermission).toBe('READ');
    });

    it('offers the empty-folder upload button where writes are allowed', () => {
        fixture.detectChanges();
        component.storageDescriptor = { connectionId: 'c', rootId: 'b', permission: 'FULL' } as any;
        component.s3ObjectsTreeNodes = [];
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="explorer-empty-title"]').textContent.trim())
            .toBe('This folder is empty');
        expect(fixture.nativeElement.querySelector('[data-testid="explorer-empty-upload"]')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="explorer-empty-readonly"]')).toBeNull();
    });

    it('says why the listing failed, with Try again, instead of calling the folder empty', () => {
        fixture.detectChanges();
        component.storageDescriptor = { connectionId: 'c', rootId: 'b', permission: 'FULL' } as any;
        component.s3ObjectsTreeNodes = null;
        component.loadError = { cause: 'network', title: 'Could not reach the storage', detail: 'Check it.' };
        fixture.detectChanges();
        const loadFiles = vi.spyOn(component, 'loadFiles').mockImplementation(() => undefined);

        const host: HTMLElement = fixture.nativeElement;
        expect(host.querySelector('[data-testid="explorer-load-error"]')?.textContent).toContain('Could not reach the storage');
        expect(host.querySelector('[data-testid="explorer-empty-title"]')).toBeNull();
        expect(host.querySelector('[data-testid="explorer-empty-upload"]')).toBeNull();
        host.querySelector<HTMLButtonElement>('[data-testid="explorer-retry"] button')!.click();
        expect(loadFiles).toHaveBeenCalledTimes(1);
    });

    it('offers to edit the connection where that can fix the listing, and not for a network failure', () => {
        fixture.detectChanges();
        // No bucket path: editableScope is about the bucket path, editableConnection about the connection.
        component.storageDescriptor = { connectionId: 'c', rootId: 'b', permission: 'FULL', editableConnection: true } as any;
        component.loadError = { cause: 'role', title: "The connection's role could not be assumed", detail: 'Edit it.', inConnection: true };
        expect(component.editConnection).toBeDefined();
        component.loadError = { cause: 'network', title: 'Could not reach the storage', detail: 'Check it.' };
        expect(component.editConnection).toBeUndefined();
        component.loadError = { cause: 'credentials', title: 'Keys', detail: 'Edit it.', inConnection: true };
        component.storageDescriptor = { connectionId: 'c', rootId: 'b', permission: 'FULL' } as any;
        expect(component.editConnection).toBeUndefined();
    });

    it("offers the failed bucket list's own edit action, where nothing is open", () => {
        fixture.detectChanges();
        const edit = vi.fn();
        component.storageDescriptor = { connectionId: 'c', rootId: '' } as any;
        component.loadError = null;
        vi.spyOn(component, 'rootFailure', 'get').mockReturnValue({ owner: {}, problem: {} as any, retry: () => { }, edit });
        expect(component.editConnection).toBe(edit);
    });

    // A connection with no buckets yet opens on none, where an upload has nowhere to go.
    it('says no bucket is open, and offers no upload, when there is none', () => {
        fixture.detectChanges();
        component.storageDescriptor = { connectionId: 'c', rootId: '', permission: 'FULL' } as any;
        component.s3ObjectsTreeNodes = [];
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="explorer-no-bucket"]')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="explorer-empty-upload"]')).toBeNull();
    });

    // Switching to a connection with none leaves no tree of the last one's bucket behind, and
    // offers the selector's New bucket where the files would be.
    it('offers a first bucket in place of the last connection\'s tree', () => {
        fixture.detectChanges();
        component.storageDescriptor = { connectionId: 'old', rootId: 'b', permission: 'FULL' } as any;
        const open = vi.fn();
        TestBed.inject(NewBucketOffers).offer('c', {}, open);

        TestBed.inject(ExplorerNavStateService).setStorageDescriptor({ connectionId: 'c', rootId: '' });
        fixture.detectChanges();

        expect(component.s3ObjectsTreeNodes).toEqual([]);
        expect(fixture.nativeElement.querySelector('[data-testid="no-buckets-yet"]')?.textContent)
            .toContain('no buckets yet');
        expect(fixture.nativeElement.querySelector('[data-testid="explorer-no-bucket"]')).toBeNull();
        fixture.nativeElement.querySelector('[data-testid="create-first-bucket"]').click();
        expect(open).toHaveBeenCalled();
    });

    // Hiding the hint made a read-only bucket look like one with no upload feature.
    it('explains a read-only bucket rather than hiding the hint', () => {
        fixture.detectChanges();
        component.storageDescriptor = { connectionId: 'c', rootId: 'b', permission: 'READ' } as any;
        component.s3ObjectsTreeNodes = [];
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="explorer-empty-upload"]')).toBeNull();
        expect(fixture.nativeElement
            .querySelector('[data-testid="explorer-empty-readonly"]').textContent.trim())
            .toBe('You have read only access to b');
    });

    // Zoom and Webex rows are FULL so they can be trashed; the connector still never writes.
    it('offers Refresh, not an upload, in an empty root where the connector never writes', () => {
        s3.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, write: false });
        fixture.detectChanges();
        component.storageDescriptor = { connectionId: 'c', rootId: 'b', permission: 'FULL' } as any;
        component.s3ObjectsTreeNodes = [];
        fixture.detectChanges();
        const loadFiles = vi.spyOn(component, 'loadFiles').mockImplementation(() => undefined);

        const host: HTMLElement = fixture.nativeElement;
        expect(host.querySelector('[data-testid="explorer-empty-upload"]')).toBeNull();
        expect(host.querySelector('[data-testid="explorer-empty-readonly"]')).toBeNull();
        host.querySelector<HTMLButtonElement>('[data-testid="explorer-empty-refresh"] button')!.click();
        expect(loadFiles).toHaveBeenCalledTimes(1);
    });

    it('renders a selection checkbox in each row and a select-all in the header', () => {
        fixture.detectChanges();

        const rowCheckbox = fixture.nativeElement
            .querySelector('.p-treetable-tbody tr[data-testid^="explorer-row-"] p-checkbox');
        expect(rowCheckbox).toBeTruthy();

        const selectAll = fixture.nativeElement
            .querySelector('p-checkbox[data-testid="explorer-select-all"]');
        expect(selectAll).toBeTruthy();
    });

    it('does not select a row when the row body is clicked', () => {
        fixture.detectChanges();
        const row = fixture.nativeElement.querySelector('.p-treetable-tbody tr');

        row.click();
        fixture.detectChanges();

        expect(component.selectedNodes).toEqual([]);
        expect(row.classList).not.toContain('p-treetable-row-selected');
    });

    it('does not declare the shared confirm dialog or downloader', () => {
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('p-confirmDialog')).toBeNull();
        expect(fixture.nativeElement.querySelector('app-file-downloader')).toBeNull();
    });
});

describe('S3ExplorerComponent nav-state wiring', () => {
    let nav: ExplorerNavStateService;

    const componentWith = (explorerService: MockedObject<any>) => new S3ExplorerComponent(
        spyObj<S3StateService>('S3StateService', ['getAllExpandedPaths']),
        { isMobile: () => false, isNarrow$: of(false) } as unknown as LayoutService,
        explorerService as unknown as ExplorerService,
        mockActionsService() as unknown as ActionsService,
        { detectChanges: () => { } } as unknown as ChangeDetectorRef,
        { nativeElement: document.createElement('div') } as ElementRef,
        spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']),
        spyObj<MessageService>('MessageService', ['add']),
        nav,
        spyObj<ExplorerToolbarSlotService>('ExplorerToolbarSlotService', ['setTemplate', 'setSelectionCount', 'setActionTarget', 'clearActionTarget']),
        noopDestroyRef,
        fakeRegistry(fakeConnector()),
        { isEnabled: () => false } as unknown as FeaturesService,
        importFromDriveStub,
        { edit: () => { } } as unknown as ConnectionEditor,
        new FolderDeletions()
    );

    const explorerServiceWith = (expanded$: Observable<any[]>) => {
        const explorerService = spyObj<ExplorerService>('ExplorerService', ['loadExpandedNodeFiles', 'loadFiles', 'release'], { pageAdded$: EMPTY });
        explorerService.loadExpandedNodeFiles.mockReturnValue(expanded$);
        explorerService.loadFiles.mockReturnValue(new BehaviorSubject([]));
        return explorerService;
    };

    beforeEach(() => { nav = new ExplorerNavStateService(); });

    it('loads files when a bucket arrives via ExplorerNavStateService', () => {
        const component = componentWith(explorerServiceWith(new BehaviorSubject([])));

        const loadSpy = vi.spyOn(component, 'loadFiles').mockImplementation(() => undefined);
        component.ngOnInit();
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });

        expect(component.storageDescriptor).toEqual({ connectionId: 'c', rootId: 'b' });
        expect(loadSpy).toHaveBeenCalled();
    });

    it('drops the listing of a bucket left for another, and lands the new one', () => {
        const first = new Subject<any[]>();
        const second = new Subject<any[]>();
        const explorerService = explorerServiceWith(first);
        explorerService.loadExpandedNodeFiles.mockReturnValueOnce(first).mockReturnValueOnce(second);
        const component = componentWith(explorerService);
        component.ngOnInit();

        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b1' });
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b2' });
        first.error({ name: 'HostNameError' });
        expect(component.loadError).toBeNull();

        second.error({ name: 'HostNameError' });
        expect(component.loadError).not.toBeNull();
    });

    // Same storage, new level: the listing under way is still this storage's.
    it('keeps the listing in flight when only the access level changes', () => {
        const listing = new Subject<any[]>();
        const explorerService = explorerServiceWith(listing);
        explorerService.loadExpandedNodeFiles.mockReturnValueOnce(listing).mockReturnValueOnce(new Subject<any[]>());
        const component = componentWith(explorerService);
        component.ngOnInit();

        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'READ' } as any);
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'FULL' } as any);
        listing.error({ name: 'HostNameError' });

        expect(component.loadError).not.toBeNull();
    });

    // A pane whose connection turned out to be gone is emptied to null. The tree must empty
    // with it, and the listing still out for the old storage must never land its failure.
    it('empties the tree when the pane loses its storage, and drops the listing in flight', () => {
        const listing = new Subject<any[]>();
        const explorerService = explorerServiceWith(listing);
        const component = componentWith(explorerService);

        component.ngOnInit();
        nav.setStorageDescriptor({ connectionId: 'gone', rootId: 'archive-test' });
        expect(component.showSpinner).toBe(true);

        const root = component.treeRoot;
        nav.setStorageDescriptor(null);
        listing.error({ name: 'HostNameError' });

        expect(explorerService.release).toHaveBeenCalledWith(root);
        expect(component.storageDescriptor).toBeUndefined();
        expect(component.s3ObjectsTreeNodes).toEqual([]);
        expect(component.loadError).toBeNull();
        expect(component.showSpinner).toBe(false);
    });
});

describe('S3ExplorerComponent upload-request wiring', () => {
    let component: S3ExplorerComponent;
    let uploadRequest$: Subject<any>;
    let changes$: Subject<any>;
    let nav: ExplorerNavStateService;

    const sd = { connectionId: 'c', rootId: 'b' } as any;
    const folderItem: any = { id: 'photos/', parentId: parentOf('photos/'), displayPath: 'photos/', name: 'photos', isFolder: true, extension: '' };

    beforeEach(() => {
        uploadRequest$ = new Subject<any>();
        changes$ = new Subject<any>();
        nav = new ExplorerNavStateService();

        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: { pageAdded$: EMPTY, release: () => { }, onSort: () => { }, loadFiles: () => of([]), loadExpandedNodeFiles: () => of([]), removeNode: () => [], findNode: () => undefined } },
                { provide: ActionsService, useValue: mockActionsService({ uploadRequest$: uploadRequest$.asObservable(), changes$: changes$.asObservable() }) },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: BucketSearchService, useValue: spyObj<BucketSearchService>('BucketSearchService', ['fetch', 'invalidate']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: ConnectorRegistry, useValue: fakeRegistry(fakeConnector()) },
                { provide: ExplorerNavStateService, useValue: nav },
            ]
        });

        component = TestBed.createComponent(S3ExplorerComponent).componentInstance;
        // Initialised first, as the app does: the nav's starting null would empty a storage handed in before.
        component.ngOnInit();
        component.storageDescriptor = sd;
    });

    it('opens the dialog targeting the requested prefix', () => {
        uploadRequest$.next({ storageDescriptor: sd, prefix: 'photos/' });

        expect(component.uploadTargetPrefix).toBe('photos/');
        expect(component.uploadDialogVisible).toBe(true);
    });

    it('ignores an upload request for another bucket', () => {
        uploadRequest$.next({
            storageDescriptor: { connectionId: 'c', rootId: 'other-bucket' },
            prefix: 'photos/',
        });

        expect(component.uploadDialogVisible).toBe(false);
    });

    it('ignores an upload request for another connection', () => {
        uploadRequest$.next({
            storageDescriptor: { connectionId: 'c2', rootId: 'b' },
            prefix: 'photos/',
        });

        expect(component.uploadDialogVisible).toBe(false);
    });

    it('headers the dialog with the destination folder prefix', () => {
        uploadRequest$.next({ storageDescriptor: sd, prefix: 'photos/' });

        expect(component.uploadDialogHeader).toBe('Upload to photos/');
    });

    it('headers the dialog with the bucket root when there is no target prefix', () => {
        component.uploadTargetPrefix = null;
        expect(component.uploadDialogHeader).toBe('Upload to bucket root');
    });

    // Resolving a file to its containing folder now happens in ActionsService
    // (see actions.service.spec.ts); this view just honours the prefix it gets.
    it('headers the dialog with the bucket root for an empty prefix', () => {
        uploadRequest$.next({ storageDescriptor: sd, prefix: '' });

        expect(component.uploadDialogHeader).toBe('Upload to bucket root');
    });

    it('closes the dialog when a bucket arrives via nav state', () => {
        vi.spyOn(component, 'loadFiles').mockImplementation(() => undefined);
        uploadRequest$.next({ storageDescriptor: sd, prefix: 'photos/' });
        expect(component.uploadDialogVisible).toBe(true);

        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b2' });

        expect(component.uploadDialogVisible).toBe(false);
        expect(component.uploadTargetPrefix).toBeNull();
    });

    it('showUploadDialog targets the bucket root', () => {
        component.uploadTargetPrefix = 'photos/';
        component.showUploadDialog();

        expect(component.uploadTargetPrefix).toBeNull();
        expect(component.uploadDialogVisible).toBe(true);
    });

    it('closes the dialog when the upload target itself is deleted', () => {
        component.treeRoot = { data: { name: '' }, children: [] };
        component.uploadTargetPrefix = 'photos/';
        component.uploadDialogVisible = true;

        component.removeItem(folderItem);

        expect(component.uploadDialogVisible).toBe(false);
        expect(component.uploadTargetPrefix).toBeNull();
    });

    // A move names the folder gone once its last object has left; the upload would bring it back.
    it('closes the dialog when a folder above the upload target is moved away', () => {
        component.treeRoot = { data: { name: '' }, children: [] };
        component.uploadTargetPrefix = 'photos/vacation/';
        component.uploadDialogVisible = true;

        changes$.next({ storage: sd, parentId: '', entryIsFolder: true, entry: { row: folderItem, gone: true } });

        expect(component.uploadDialogVisible).toBe(false);
        expect(component.uploadTargetPrefix).toBeNull();
    });

    it('closes the dialog when an ancestor of the upload target is deleted', () => {
        component.treeRoot = { data: { name: '' }, children: [] };
        component.uploadTargetPrefix = 'photos/vacation/';
        component.uploadDialogVisible = true;

        component.removeItem(folderItem);

        expect(component.uploadDialogVisible).toBe(false);
        expect(component.uploadTargetPrefix).toBeNull();
    });

    it('leaves the dialog open when an unrelated folder is deleted', () => {
        const unrelated: any = { id: 'docs/', parentId: parentOf('docs/'), displayPath: 'docs/', name: 'docs', isFolder: true, extension: '' };
        component.treeRoot = { data: { name: '' }, children: [] };
        component.uploadTargetPrefix = 'photos/';
        component.uploadDialogVisible = true;

        component.removeItem(unrelated);

        expect(component.uploadDialogVisible).toBe(true);
        expect(component.uploadTargetPrefix).toBe('photos/');
    });

    // A deleted FILE can never contain the upload target, so a prefix that
    // happens to start with the file's key must not close the dialog.
    it('leaves the dialog open when a file is deleted', () => {
        const deletedFile: any = { id: 'photos', parentId: parentOf('photos'), displayPath: 'photos', name: 'photos', isFolder: false, extension: '' };
        component.treeRoot = { data: { name: '' }, children: [] };
        component.uploadTargetPrefix = 'photos/';
        component.uploadDialogVisible = true;

        component.removeItem(deletedFile);

        expect(component.uploadDialogVisible).toBe(true);
        expect(component.uploadTargetPrefix).toBe('photos/');
    });

    it('no longer invalidates the search cache — the delete executor does that now', () => {
        const search = TestBed.inject(BucketSearchService);
        component.treeRoot = { data: { name: '' }, children: [] };

        component.removeItem({ id: 'docs/gone.txt', parentId: parentOf('docs/gone.txt'), displayPath: 'docs/gone.txt', name: 'gone.txt', isFolder: false, extension: 'txt' });

        expect(search.invalidate).not.toHaveBeenCalled();
    });

    it('does not throw when there is no upload target', () => {
        const unrelated: any = { id: 'docs/', parentId: parentOf('docs/'), displayPath: 'docs/', name: 'docs', isFolder: true, extension: '' };
        component.treeRoot = { data: { name: '' }, children: [] };
        component.uploadTargetPrefix = null;
        component.uploadDialogVisible = false;

        expect(() => component.removeItem(unrelated)).not.toThrow();
        expect(component.uploadTargetPrefix).toBeNull();
    });
});

describe('S3ExplorerComponent checkbox selection', () => {
    let component: S3ExplorerComponent;

    // A folder node with children, so the tests can prove selection does NOT
    // walk into them. PrimeNG's TreeTable would have; this component must not.
    function node(id: string, name: string, children: any[] = []): any {
        return { data: { id, name, folder: children.length > 0 }, children };
    }

    beforeEach(() => {
        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: {
                        pageAdded$: EMPTY, release: () => { },
                        onSort: () => { },
                        loadFiles: () => of([]),
                        loadExpandedNodeFiles: () => of([]),
                    } },
                { provide: ActionsService, useValue: mockActionsService() },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                ExplorerNavStateService,
            ]
        });

        component = TestBed.createComponent(S3ExplorerComponent).componentInstance;
        component.storageDescriptor = { connectionId: 'c', rootId: 'b' } as any;
    });

    it('selects only the folder that was checked, never its children', () => {
        const child = node('c1', 'inner.txt');
        const folder = node('f1', 'docs', [child]);
        component.s3ObjectsTreeNodes = [folder];

        component.toggleNode(folder, true);

        expect(component.isSelected(folder)).toBe(true);
        expect(component.isSelected(child)).toBe(false);
        expect(component.selectedNodes.length).toBe(1);
    });

    it('leaves the parent unselected when every child is checked', () => {
        const a = node('c1', 'a.txt');
        const b = node('c2', 'b.txt');
        const folder = node('f1', 'docs', [a, b]);
        component.s3ObjectsTreeNodes = [folder];

        component.toggleNode(a, true);
        component.toggleNode(b, true);

        expect(component.isSelected(folder)).toBe(false);
        expect(component.selectedNodes.length).toBe(2);
    });

    it('unchecking removes only that node', () => {
        const a = node('1', 'a.txt');
        const b = node('2', 'b.txt');
        component.s3ObjectsTreeNodes = [a, b];

        component.toggleNode(a, true);
        component.toggleNode(b, true);
        component.toggleNode(a, false);

        expect(component.isSelected(a)).toBe(false);
        expect(component.isSelected(b)).toBe(true);
    });

    it('does not add a duplicate when checking an already-selected node', () => {
        const a = node('1', 'a.txt');
        component.s3ObjectsTreeNodes = [a];

        component.toggleNode(a, true);
        component.toggleNode(a, true);

        expect(component.selectedNodes.length).toBe(1);
    });

    it('reports allRootSelected only when every root node is selected', () => {
        const a = node('1', 'a.txt');
        const b = node('2', 'b.txt');
        component.s3ObjectsTreeNodes = [a, b];

        expect(component.allRootSelected).toBe(false);
        component.toggleNode(a, true);
        expect(component.allRootSelected).toBe(false);
        component.toggleNode(b, true);
        expect(component.allRootSelected).toBe(true);
    });

    it('reports allRootSelected as false for an empty tree', () => {
        component.s3ObjectsTreeNodes = [];
        expect(component.allRootSelected).toBe(false);
    });

    it('select-all covers root nodes only, not nested children', () => {
        const child = node('c1', 'inner.txt');
        const folder = node('f1', 'docs', [child]);
        const file = node('r1', 'top.txt');
        component.s3ObjectsTreeNodes = [folder, file];

        component.toggleSelectAll(true);

        expect(component.selectedNodes.length).toBe(2);
        expect(component.isSelected(folder)).toBe(true);
        expect(component.isSelected(file)).toBe(true);
        expect(component.isSelected(child)).toBe(false);
    });

    it('select-all off clears the selection', () => {
        component.s3ObjectsTreeNodes = [node('1', 'a.txt')];
        component.toggleSelectAll(true);

        component.toggleSelectAll(false);

        expect(component.selectedNodes).toEqual([]);
        expect(component.allRootSelected).toBe(false);
    });

    it('keeps selectedItems in step with selectedNodes', () => {
        const a = node('1', 'a.txt');
        component.s3ObjectsTreeNodes = [a];

        component.toggleNode(a, true);
        expect(component.selectedItems.length).toBe(1);

        component.toggleNode(a, false);
        expect(component.selectedItems).toEqual([]);
    });

    it('clears the selection when the tree is rebuilt', () => {
        const a = node('1', 'a.txt');
        component.s3ObjectsTreeNodes = [a];
        component.toggleNode(a, true);
        expect(component.selectedNodes.length).toBe(1);

        component.loadFiles();

        expect(component.selectedNodes).toEqual([]);
        expect(component.selectedItems).toEqual([]);
        expect(component.selectedIds.size).toBe(0);
    });

    it('unchecking a node that was never selected is a no-op', () => {
        const a = node('1', 'a.txt');
        component.s3ObjectsTreeNodes = [a];

        component.toggleNode(a, false);

        expect(component.selectedNodes).toEqual([]);
    });

    it('marks a child of a checked folder as covered by its ancestor', () => {
        const child = node('c1', 'inner.txt');
        const folder = node('f1', 'docs', [child]);
        child.parent = folder;
        component.s3ObjectsTreeNodes = [folder];

        component.toggleNode(folder, true);

        expect(component.isCoveredByAncestor(child)).toBe(true);
        expect(component.isRowSelected(child)).toBe(true);
        // The display changes; the selection does not.
        expect(component.isSelected(child)).toBe(false);
        expect(component.selectedNodes.length).toBe(1);
    });

    it('reports no coverage when nothing is selected', () => {
        const child = node('c1', 'inner.txt');
        const folder = node('f1', 'docs', [child]);
        child.parent = folder;

        expect(component.isCoveredByAncestor(child)).toBe(false);
        expect(component.isRowSelected(child)).toBe(false);
    });

    it('reports coverage through a grandparent', () => {
        const leaf = node('g1', 'deep.txt');
        const mid = node('m1', 'sub', [leaf]);
        const top = node('t1', 'top', [mid]);
        leaf.parent = mid;
        mid.parent = top;
        component.s3ObjectsTreeNodes = [top];

        component.toggleNode(top, true);

        expect(component.isCoveredByAncestor(leaf)).toBe(true);
    });

    it('does not treat a sibling as covered', () => {
        const child = node('c1', 'inner.txt');
        const folder = node('f1', 'docs', [child]);
        const sibling = node('s1', 'other.txt');
        child.parent = folder;
        component.s3ObjectsTreeNodes = [folder, sibling];

        component.toggleNode(folder, true);

        expect(component.isCoveredByAncestor(sibling)).toBe(false);
        expect(component.isRowSelected(sibling)).toBe(false);
    });

    it('drops an already-selected descendant when its folder is checked', () => {
        const child = node('c1', 'inner.txt');
        const folder = node('f1', 'docs', [child]);
        child.parent = folder;
        component.s3ObjectsTreeNodes = [folder];

        component.toggleNode(child, true);
        expect(component.selectedNodes.length).toBe(1);

        component.toggleNode(folder, true);

        expect(component.selectedNodes.length).toBe(1);
        expect(component.isSelected(folder)).toBe(true);
        expect(component.isSelected(child)).toBe(false);
    });

    it('selects a click range as its outermost rows: a folder in it stands for its loaded children', () => {
        const child = node('c1', 'inner.txt');
        const folder = node('f1', 'docs', [child]);
        const other = node('o1', 'keep.txt');
        const stray = node('s1', 'stray.txt');
        child.parent = folder;
        component.s3ObjectsTreeNodes = [folder, other];
        component.toggleNode(stray, true);

        component.keyboardHost.replaceTicks([folder, child, other]);

        expect(component.selectedNodes.map(n => n.data.id)).toEqual(['f1', 'o1']);
        expect(component.isRowSelected(child)).toBe(true);
    });

    it('selects a child alone once a click range starts inside its folder', () => {
        const child = node('c1', 'inner.txt');
        const folder = node('f1', 'docs', [child]);
        const other = node('o1', 'keep.txt');
        child.parent = folder;
        component.s3ObjectsTreeNodes = [folder, other];
        component.toggleNode(folder, true);

        component.keyboardHost.replaceTicks([child, other]);

        expect(component.selectedNodes.map(n => n.data.id)).toEqual(['c1', 'o1']);
    });

    it('keeps unrelated selections when a folder is checked', () => {
        const child = node('c1', 'inner.txt');
        const folder = node('f1', 'docs', [child]);
        const other = node('o1', 'keep.txt');
        child.parent = folder;
        component.s3ObjectsTreeNodes = [folder, other];

        component.toggleNode(other, true);
        component.toggleNode(folder, true);

        expect(component.selectedNodes.length).toBe(2);
        expect(component.isSelected(other)).toBe(true);
    });
});

// Removing a folder must also drop any individually-checked descendant of it.
// These use the REAL ExplorerService: the bug lives in how findNode and
// removeNode leave the tree, and a stubbed service cannot reproduce it.
describe('S3ExplorerComponent selection pruning on delete', () => {
    let component: S3ExplorerComponent;
    let explorerService: ExplorerService;

    const sd = { connectionId: 'c', rootId: 'b' } as any;

    function build(...keys: string[]): void {
        component.treeRoot = { data: { name: '' } as any, children: [] };
        component.s3ObjectsTreeNodes = [...explorerService.buildTree(sd, component.treeRoot, keys.map(key => ({ bucket: 'b', key, size: 1, lastModified: '2026-01-01T00:00:00Z' })))];
    }

    function node(key: string): any {
        return explorerService.findNode(key, component.treeRoot, sd);
    }

    function deleteFolder(key: string): void {
        component.removeItem({ id: key, parentId: parentOf(key), displayPath: key, name: key.replace(/\/$/, '').split('/').pop(), isFolder: true, extension: '' });
    }

    function selectedNames(): string[] {
        return component.selectedNodes.map(n => n.data.name);
    }

    beforeEach(() => {
        explorerService = new ExplorerService(fakeRegistry(fakeConnector()), { isPathExpanded: () => false, saveExpandedPath: () => { } } as any);

        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: explorerService },
                { provide: ActionsService, useValue: mockActionsService() },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                ExplorerNavStateService,
            ],
        });

        component = TestBed.createComponent(S3ExplorerComponent).componentInstance;
        component.storageDescriptor = sd;
    });

    it('drops a checked descendant when its root-level folder is deleted', () => {
        build('docs/one.txt', 'docs/two.txt');
        component.toggleNode(node('docs/one.txt'), true);
        expect(selectedNames()).toEqual(['one.txt']);

        deleteFolder('docs/');

        expect(selectedNames()).toEqual([]);
    });

    // removeNode takes a different branch for a nested folder than a root-level
    // one — it nulls the direct children's parent links — so both need cover.
    it('drops a checked descendant when a nested folder is deleted', () => {
        build('a/b/c.txt');
        component.toggleNode(node('a/b/c.txt'), true);

        deleteFolder('a/b/');

        expect(selectedNames()).toEqual([]);
    });

    it('drops a checked grandchild when the folder above its parent is deleted', () => {
        build('a/b/c/deep.txt');
        component.toggleNode(node('a/b/c/deep.txt'), true);

        deleteFolder('a/');

        expect(selectedNames()).toEqual([]);
    });

    it('keeps a checked node that lives outside the deleted folder', () => {
        build('docs/one.txt', 'keep.txt');
        component.toggleNode(node('keep.txt'), true);

        deleteFolder('docs/');

        expect(selectedNames()).toEqual(['keep.txt']);
    });

    // Already handled before the prune by an object-identity filter; kept so the
    // rewrite to a reachability prune cannot regress it.
    it('drops the deleted node itself from the selection', () => {
        build('solo.txt');
        component.toggleNode(node('solo.txt'), true);

        component.removeItem({ id: 'solo.txt', parentId: parentOf('solo.txt'), displayPath: 'solo.txt', name: 'solo.txt', isFolder: false, extension: 'txt' });

        expect(selectedNames()).toEqual([]);
    });

    // A folder is an atom: deleting one object inside a checked folder leaves
    // the folder itself checked, because it is still in the tree.
    it('keeps a checked folder when one object inside it is deleted', () => {
        build('docs/one.txt', 'docs/two.txt');
        component.toggleNode(node('docs'), true);

        component.removeItem({ id: 'docs/one.txt', parentId: parentOf('docs/one.txt'), displayPath: 'docs/one.txt', name: 'one.txt', isFolder: false, extension: 'txt' });

        expect(selectedNames()).toEqual(['docs']);
    });
});

describe('S3ExplorerComponent column set by viewport width', () => {
    function componentWith(isNarrow: boolean, isMobile: () => boolean = () => false): S3ExplorerComponent {
        const nav = new ExplorerNavStateService();
        const explorerService = spyObj<ExplorerService>('ExplorerService', ['loadExpandedNodeFiles', 'loadFiles', 'release'], { pageAdded$: EMPTY });
        explorerService.loadExpandedNodeFiles.mockReturnValue(new BehaviorSubject([]));
        explorerService.loadFiles.mockReturnValue(new BehaviorSubject([]));

        return new S3ExplorerComponent(
            spyObj<S3StateService>('S3StateService', ['getAllExpandedPaths']),
            { isMobile, isNarrow$: of(isNarrow) } as unknown as LayoutService,
            explorerService as unknown as ExplorerService,
            mockActionsService() as unknown as ActionsService,
            { detectChanges: () => { } } as unknown as ChangeDetectorRef,
            { nativeElement: document.createElement('div') } as ElementRef,
            spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']),
            spyObj<MessageService>('MessageService', ['add']),
            nav,
            spyObj<ExplorerToolbarSlotService>('ExplorerToolbarSlotService', ['setTemplate', 'setSelectionCount', 'setActionTarget', 'clearActionTarget']),
            noopDestroyRef,
            fakeRegistry(fakeConnector()),
            { isEnabled: () => false } as unknown as FeaturesService,
            importFromDriveStub,
            { edit: () => { } } as unknown as ConnectionEditor,
            new FolderDeletions()
        );
    }

    it('renders only name and actions on a narrow viewport', () => {
        const component = componentWith(true);
        component.ngOnInit();
        expect(component.columns.map(c => c.field)).toEqual(['name', 'actions']);
    });

    it('renders the full column set on a wide viewport', () => {
        const component = componentWith(false);
        component.ngOnInit();
        expect(component.columns.map(c => c.field))
            .toEqual(['name', 'extension', 'size', 'lastModified', 'actions']);
    });

    it('ignores the user-agent helper', () => {
        const isMobile = vi.fn().mockReturnValue(true);
        const component = componentWith(true, isMobile);
        component.ngOnInit();
        expect(isMobile).not.toHaveBeenCalled();
    });
});

describe('S3ExplorerComponent.onFileCopiedMoved storage identity', () => {
    let component: S3ExplorerComponent;
    let fixture: ComponentFixture<S3ExplorerComponent>;
    let explorerService: MockedObject<ExplorerService>;

    const thisStorage = { connectionId: 'c', rootId: 'b' };
    const otherStorage = { connectionId: 'other', rootId: 'elsewhere' };

    function transfer(overrides: any = {}) {
        return {
            sourceObject: { key: 'a/file.txt', bucket: 'b' },
            destinationObject: { key: 'moved/file.txt', bucket: 'b' },
            moved: true,
            source: thisStorage,
            destination: thisStorage,
            ...overrides,
        };
    }

    beforeEach(() => {
        explorerService = spyObj<ExplorerService>('ExplorerService', [
            'findNode', 'buildTree', 'removeNode', 'loadFiles', 'loadExpandedNodeFiles', 'onSort', 'release', 'markRemoved'
        ], { pageAdded$: EMPTY });
        explorerService.buildTree.mockReturnValue([]);
        explorerService.findNode.mockReturnValue(undefined);
        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: explorerService },
                { provide: ActionsService, useValue: mockActionsService() },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                ExplorerNavStateService,
                { provide: ConnectorRegistry, useValue: fakeRegistry(fakeConnector()) },
            ]
        });

        fixture = TestBed.createComponent(S3ExplorerComponent);
        component = fixture.componentInstance;
        component.storageDescriptor = thisStorage as any;
        component.treeRoot = { data: { name: '' }, children: [] } as any;
    });

    // The source side is changes$'s alone: hearing it here too was a second way to one removal.
    // findNode returns the source's row, so a result that still removed would take it away.
    it('removes nothing at the source end, which arrives on changes$', () => {
        explorerService.findNode.mockReturnValue({ data: { id: 'a/file.txt', name: 'file.txt' } } as any);

        component.onFileCopiedMoved(transfer({ destination: otherStorage }) as any);

        expect(explorerService.removeNode).not.toHaveBeenCalled();
        expect(explorerService.markRemoved).not.toHaveBeenCalled();
    });

    it('ignores the destination end when the move landed in another bucket', () => {
        vi.spyOn(component, 'onFileUploaded').mockImplementation(() => undefined);

        component.onFileCopiedMoved(transfer({ destination: otherStorage }) as any);

        expect(component.onFileUploaded).not.toHaveBeenCalled();
    });
});

describe('S3ExplorerComponent search-folder wiring', () => {
    let component: S3ExplorerComponent;
    let searchFolder$: Subject<any>;

    const sd = { connectionId: 'c', rootId: 'b' } as any;

    beforeEach(() => {
        searchFolder$ = new Subject<any>();

        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: { pageAdded$: EMPTY, release: () => { }, onSort: () => { }, loadFiles: () => of([]), loadExpandedNodeFiles: () => of([]), removeNode: () => [], findNode: () => undefined } },
                { provide: ActionsService, useValue: mockActionsService({ searchFolder$: searchFolder$.asObservable() }) },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: ExplorerNavStateService, useValue: new ExplorerNavStateService() },
            ]
        });

        component = TestBed.createComponent(S3ExplorerComponent).componentInstance;
        // Initialised first, as the app does: the nav's starting null would empty a storage handed in before.
        component.ngOnInit();
        component.storageDescriptor = sd;
    });

    it('opens the search dialog scoped to the requested folder', () => {
        searchFolder$.next({ storageDescriptor: sd, prefix: 'reports/' });

        expect(component.searchDialogVisible).toBe(true);
        expect(component.searchScope).toEqual({ storageDescriptor: sd, prefix: 'reports/' });
    });

    it('ignores a search request for another bucket', () => {
        searchFolder$.next({
            storageDescriptor: { connectionId: 'c', rootId: 'other-bucket' },
            prefix: 'reports/',
        });

        expect(component.searchDialogVisible).toBe(false);
    });

    it('ignores a search request for another connection', () => {
        searchFolder$.next({
            storageDescriptor: { connectionId: 'c2', rootId: 'b' },
            prefix: 'reports/',
        });

        expect(component.searchDialogVisible).toBe(false);
    });
});

describe('S3ExplorerComponent row measurement', () => {
    let host: HTMLElement;
    let foreign: HTMLElement;

    // A real <table>: the HTML parser drops <tbody>/<tr> outside one, and the selector
    // under test is '.explorer tbody tr[data-row-id]'. Height goes on the cell so the row
    // box is exactly the value asked for. An optional message row goes first, as PrimeNG
    // can leave the empty message in the tbody for a tick after the nodes arrive.
    function rowTable(rowHeightPx: number, messageRowPx?: number): HTMLElement {
        const wrapper = document.createElement('div');
        wrapper.className = 'explorer';
        const message = messageRowPx === undefined ? ''
            : `<tr><td style="height:${messageRowPx}px;padding:0;border:0"></td></tr>`;
        wrapper.innerHTML =
            `<table style="border-collapse:collapse"><tbody>`
                + message
                + `<tr data-row-id="a"><td style="height:${rowHeightPx}px;padding:0;border:0"></td></tr>`
                + `</tbody></table>`;
        return wrapper;
    }

    function componentWith(hostEl: HTMLElement): S3ExplorerComponent {
        const explorerService = spyObj<ExplorerService>('ExplorerService', ['loadExpandedNodeFiles', 'loadFiles', 'release'], { pageAdded$: EMPTY });
        explorerService.loadExpandedNodeFiles.mockReturnValue(of([]));
        explorerService.loadFiles.mockReturnValue(of([]));

        return new S3ExplorerComponent(
            spyObj<S3StateService>('S3StateService', ['saveExpandedPath', 'removeExpandedPath']),
            { isMobile: () => false, isNarrow$: of(false) } as unknown as LayoutService,
            explorerService as unknown as ExplorerService,
            mockActionsService() as unknown as ActionsService,
            { detectChanges: () => { } } as unknown as ChangeDetectorRef,
            { nativeElement: hostEl } as ElementRef,
            spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']),
            spyObj<MessageService>('MessageService', ['add']),
            new ExplorerNavStateService(),
            spyObj<ExplorerToolbarSlotService>('ExplorerToolbarSlotService', ['setTemplate', 'setSelectionCount', 'setActionTarget', 'clearActionTarget']),
            noopDestroyRef,
            fakeRegistry(fakeConnector()),
            { isEnabled: () => false } as unknown as FeaturesService,
            importFromDriveStub,
            { edit: () => { } } as unknown as ConnectionEditor,
            new FolderDeletions()
        );
    }

    beforeEach(() => {
        // Earlier in the document than ours, so a global
        // document.querySelector('app-s3-explorer …') finds this one first.
        foreign = document.createElement('app-s3-explorer');
        foreign.appendChild(rowTable(11));
        document.body.appendChild(foreign);

        host = document.createElement('app-s3-explorer');
        host.appendChild(rowTable(42));
        document.body.appendChild(host);
    });

    afterEach(() => {
        foreign.remove();
        host.remove();
    });

    it('measures a row inside its own host, not the first one in the document', () => {
        const component = componentWith(host);
        component.s3ObjectsTreeNodes = [{ data: {} } as any];

        component.setVirtualScrollItemSize();

        expect(component.virtualScrollItemSize).toBe(42);
    });

    it('measures a data row, not the empty message still in the tbody', () => {
        host.replaceChildren(rowTable(42, 300));
        const component = componentWith(host);
        component.s3ObjectsTreeNodes = [{ data: {} } as any];

        component.setVirtualScrollItemSize();

        expect(component.virtualScrollItemSize).toBe(42);
    });

    it('measures nothing when the tree is empty', () => {
        const component = componentWith(host);
        component.s3ObjectsTreeNodes = [];
        component.virtualScrollItemSize = 0;

        component.setVirtualScrollItemSize();

        expect(component.virtualScrollItemSize).toBe(0);
    });
});

describe('S3ExplorerComponent result-stream storage gating', () => {
    let component: S3ExplorerComponent;
    let uploadResult$: Subject<any>;
    let createFolderResult$: Subject<any>;
    let createFolderOpen$: Subject<any>;
    let locateKey: Mock;

    const sd = { connectionId: 'c', rootId: 'b' } as any;

    beforeEach(() => {
        uploadResult$ = new Subject<any>();
        createFolderResult$ = new Subject<any>();
        createFolderOpen$ = new Subject<any>();
        locateKey = vi.fn().mockReturnValue(of(undefined));

        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: { pageAdded$: EMPTY, release: () => { }, onSort: () => { }, loadFiles: () => of([]), loadExpandedNodeFiles: () => of([]), removeNode: () => [], findNode: () => undefined, locateKey } },
                { provide: ActionsService, useValue: mockActionsService({
                        filesUpload: { result$: uploadResult$.asObservable() },
                        createFolder: { result$: createFolderResult$.asObservable() },
                        openFolder$: createFolderOpen$.asObservable(),
                    }) },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: ExplorerNavStateService, useValue: new ExplorerNavStateService() },
            ]
        });

        component = TestBed.createComponent(S3ExplorerComponent).componentInstance;
        component.ngOnInit();
        component.storageDescriptor = sd;
    });

    it('ignores an upload result from another connection', () => {
        vi.spyOn(component, 'onFileUploaded').mockImplementation(() => undefined);

        uploadResult$.next({ key: 'a.txt', bucket: 'b', storage: { connectionId: 'c2', rootId: 'b' } });

        expect(component.onFileUploaded).not.toHaveBeenCalled();
    });

    it('accepts an upload result from the storage on screen', () => {
        vi.spyOn(component, 'onFileUploaded').mockImplementation(() => undefined);

        uploadResult$.next({ key: 'a.txt', bucket: 'b', storage: { connectionId: 'c', rootId: 'b' } });

        expect(component.onFileUploaded).toHaveBeenCalled();
    });

    // An S3Object key is absolute, but onFileUploaded relativises it against the
    // descriptor on screen — toRelativeKey leaves a foreign-scope key untouched, so
    // the row would render at the wrong depth.
    it('ignores an upload result from the same bucket under a different scope', () => {
        vi.spyOn(component, 'onFileUploaded').mockImplementation(() => undefined);

        uploadResult$.next({ key: 'team/a.txt', bucket: 'b', storage: { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' } });

        expect(component.onFileUploaded).not.toHaveBeenCalled();
    });

    it('ignores a create-folder result from another connection', () => {
        vi.spyOn(component, 'onFileUploaded').mockImplementation(() => undefined);

        createFolderResult$.next({ key: 'docs/', bucket: 'b', storage: { connectionId: 'c2', rootId: 'b' } });

        expect(component.onFileUploaded).not.toHaveBeenCalled();
    });

    // The tree-table has no current folder to move to, so "Open it" reveals the
    // folder's row, selects it and unfolds it.
    it('reveals and expands the folder the create dialog found already there', () => {
        const node = { data: { id: 'docs/', folder: true }, children: [] } as any;
        locateKey.mockReturnValue(of(node));
        const expand = vi.spyOn(component as any, 'setNodeExpanded').mockImplementation(() => undefined);
        vi.spyOn(component, 'onSelectionChange').mockImplementation(() => undefined);
        component.s3ObjectsTreeNodes = [];

        createFolderOpen$.next({ storageDescriptor: { connectionId: 'c', rootId: 'b' }, folderId: 'docs/' });

        expect(vi.mocked(locateKey).mock.lastCall[2]).toBe('docs/');
        expect(expand).toHaveBeenCalledWith(node, true);
        expect(component.onSelectionChange).toHaveBeenCalledWith([node]);
    });

    it('ignores an open meant for another connection', () => {
        createFolderOpen$.next({ storageDescriptor: { connectionId: 'c2', rootId: 'b' }, folderId: 'docs/' });

        expect(locateKey).not.toHaveBeenCalled();
    });
});

describe('S3ExplorerComponent toolbar binding', () => {
    let component: S3ExplorerComponent;
    let fixture: ComponentFixture<S3ExplorerComponent>;
    let connector: ReturnType<typeof fakeConnector>;

    beforeEach(() => {
        connector = fakeConnector();
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            // The real p-button, so a greyed toolbar button is a disabled <button>.
            imports: [ButtonModule],
            declarations: [S3ExplorerComponent, FileDatePipe, ExplorerActionsComponent, ToolbarOutletComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: { pageAdded$: EMPTY, release: () => { }, onSort: () => { }, loadFiles: () => of([]) } },
                { provide: ActionsService, useValue: mockActionsService() },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                ExplorerNavStateService,
            ],
        });

        fixture = TestBed.createComponent(S3ExplorerComponent);
        component = fixture.componentInstance;
        // Same reason the sorting bed at :277 does it: this reaches into the real
        // p-treeTable, which NO_ERRORS_SCHEMA has stubbed away.
        vi.spyOn(component, 'setVirtualScrollItemSize').mockImplementation(() => undefined);
        fixture.detectChanges();
        // The actions live inside *ngIf="storageDescriptor && storageDescriptor.rootId".
        component.storageDescriptor = { connectionId: 'c', rootId: 'b' } as any;
        component.s3ObjectsTreeNodes = [];
        fixture.detectChanges();
    });

    it('tells the toolbar how many rows are selected', () => {
        // Named: the toolbar now reads each selected row's own level, which goes through
        // toExplorerItem — so a stub thinner than a real node cannot stand in.
        component.selectedNodes = [{ data: { id: 'a', name: 'a.txt' } },
            { data: { id: 'b', name: 'b.txt' } }] as any;
        fixture.detectChanges();

        expect(stampToolbar((component as any).toolbarActionsTemplate).selectionCount).toBe(2);
    });

    // The toolbar is a template the shell stamps elsewhere, so each (output)="handler()" in it
    // is reached only by clicking the stamped button. The e2e suite was the only thing that did.
    it('runs each handler from its toolbar button', () => {
        const file = { parent: { data: { id: 'docs/', name: 'docs', folder: true } },
            data: { id: 'docs/a.txt', name: 'a.txt', folder: false } } as any;
        // Assigned by the scope subscription, which this bed bypasses.
        component.caps = effectiveCapabilities(FAKE_CAPABILITIES, {});
        component.onSelectionChange([file]);
        // Paste is greyed until something is on the clipboard.
        (component as any).fileActionService.clipboard.set({ connectionId: 'c', rootId: 'b' },
            [toExplorerItem(file, { connectionId: 'c', rootId: 'b' } as any)], 'copy');
        fixture.detectChanges();
        expectToolbarRunsHandlers(component, (component as any).toolbarActionsTemplate, {
            'create-folder': 'onCreateFolder', paste: 'onPasteSelected', refresh: 'loadFiles',
            search: 'onOpenSearch', copy: 'copyItems', cut: 'cutItems', rename: 'rename',
            delete: 'deleteItems',
        }, [expect.objectContaining({ id: 'docs/a.txt' })]);
    });

    const stampedUpload = () =>
        stampToolbarElement((component as any).toolbarActionsTemplate).querySelector('app-upload-button');

    // Inside an archive no grant would make a write work, so the controls are left out rather
    // than greyed; the archive's own row, a file in a writable folder, keeps them.
    it('leaves out the write controls while the selection is inside an archive', () => {
        connector.itemCapabilities.mockImplementation(item => item.id.includes('!/')
            ? { write: false, rename: false, move: false, delete: false } : {});
        // Assigned by the scope subscription, which this bed bypasses.
        component.caps = effectiveCapabilities(FAKE_CAPABILITIES, {});
        const archive = { data: { id: 'a.zip', name: 'a.zip', contentsId: 'a.zip!/' } } as any;
        const inside = { parent: archive, data: { id: 'a.zip!/x.txt', name: 'x.txt', permission: 'READ' } } as any;

        component.selectedNodes = [inside];
        fixture.detectChanges();
        let actions = stampToolbar((component as any).toolbarActionsTemplate);
        expect(component.writableHere).toBe(false);
        expect(actions.showsUpload).toBe(false);
        expect(actions.showsCreateFolder).toBe(false);
        expect(actions.showsPaste).toBe(false);
        expect(actions.showsRename).toBe(false);
        expect(actions.showsDelete).toBe(false);
        expect(stampedUpload(), "the tree-table's own Upload button").toBeNull();

        component.selectedNodes = [archive];
        fixture.detectChanges();
        actions = stampToolbar((component as any).toolbarActionsTemplate);
        expect(component.writableHere).toBe(true);
        expect(stampedUpload()).not.toBeNull();
        expect(actions.showsCreateFolder).toBe(true);
        expect(actions.showsDelete).toBe(true);
    });

    // This view has no current folder: Upload, New folder and Paste act in the folder the
    // FIRST selected row sits in, while Cut and Delete act on the whole selection — so the
    // two gates read different levels, exactly as they do in the two-pane view.
    describe('selection permission', () => {

        const scope = (permission?: string) => component.storageDescriptor = { connectionId: 'c', rootId: 'b', permission } as any;

        const rowNode = (name: string, permission?: string) => ({ data: { id: name, name, permission } }) as any;

        const folderNode = (name: string, permission?: string) => ({ data: { id: name, name, folder: true, permission } }) as any;

        const fileIn = (parent: any, name: string, permission?: string) => ({ parent, data: { id: `${parent.data.name}/${name}`, name, folder: false,
                permission } }) as any;

        it('gates delete on the weakest level across the selected rows', () => {
            scope('FULL');
            component.onSelectionChange([rowNode('a.txt', 'FULL'), rowNode('b.txt', 'READ')]);

            expect(component.canDeleteSelection).toBe(false);
            expect(component.canWriteHere, 'both rows sit at the root, which is FULL').toBe(true);
        });

        it('allows both when every selected row permits it', () => {
            scope('FULL');
            component.onSelectionChange([rowNode('a.txt', 'FULL'), rowNode('b.txt', 'FULL')]);

            expect(component.canDeleteSelection).toBe(true);
            expect(component.canWriteHere).toBe(true);
        });

        // A row carrying no level of its own means "the connection maximum applies here",
        // which has to enter the minimum — leave it out and a stronger sibling speaks for
        // the whole batch.
        it('folds a level-less row into the minimum at the connection maximum', () => {
            scope('WRITE');
            component.onSelectionChange([rowNode('a.txt', 'FULL'), rowNode('b.txt')]);

            expect(component.canDeleteSelection).toBe(false);
        });

        it('falls back to the connection maximum when nothing is selected', () => {
            scope('WRITE');
            component.onSelectionChange([]);

            expect(component.canWriteHere).toBe(true);
            expect(component.canDeleteSelection, 'WRITE cannot delete').toBe(false);
        });

        // A scope root DOES carry a level of its own: the listing that builds the tree stamps
        // treeRoot from the root's own marker object. Reaching past it to the connection
        // maximum enabled Upload on a read-only scope root, and the same button then greyed
        // the moment any top-level row was ticked — which resolves treeRoot after all.
        it('gates the location actions on the scope root level when nothing is selected', () => {
            scope('FULL');
            component.treeRoot = { data: { name: '', folder: true, permission: 'READ' } } as any;
            component.onSelectionChange([]);

            expect(component.canWriteHere).toBe(false);
            expect(component.locationDenyReason).toBe('You have read only access to b');
        });

        it('names the scope folder at a scoped root', () => {
            component.storageDescriptor = { connectionId: 'c', rootId: 'media', rootPrefix: 'marketing/', permission: 'READ' } as any;
            component.treeRoot = { data: { name: '', folder: true, permission: 'READ' } } as any;
            component.onSelectionChange([]);

            expect(component.locationDenyReason).toBe('You have read only access to marketing');
        });

        it('still falls back to the connection maximum at an unstamped root', () => {
            scope('FULL');
            component.treeRoot = { data: { name: '', folder: true } } as any;
            component.onSelectionChange([]);

            expect(component.canWriteHere).toBe(true);
        });

        it('permits everything on a connection that carries no level at all', () => {
            scope(undefined);
            component.onSelectionChange([rowNode('a.txt')]);

            expect(component.canWriteHere).toBe(true);
            expect(component.canDeleteSelection).toBe(true);
            expect(component.locationDenyReason, 'nothing to explain').toBe('');
            expect(component.selectionDenyReason, 'nothing to explain').toBe('');
        });

        it('says which level the greyed controls are held at', () => {
            scope('READ');
            component.onSelectionChange([rowNode('a.txt')]);

            expect(component.selectionDenyReason).toBe('You have read only access to the selected items');
        });

        // A drop on a FILE row lands in the folder it sits in — containingPrefixOf and
        // copyMoveFiles both say so — so the file's own level does not decide it.
        it('resolves a file row drop level from the folder it sits in', () => {
            const invoices = { data: { folder: true, name: 'invoices', permission: 'READ' } } as any;
            const march = { data: { id: 'invoices/march.pdf', folder: false, name: 'march.pdf',
                    permission: 'FULL' }, parent: invoices } as any;

            expect(component.containingPermissionOf(march)).toBe('READ');
        });

        it('resolves a folder row drop level from the folder itself', () => {
            const designs = { data: { folder: true, name: 'designs', permission: 'FULL' },
                parent: { data: { folder: true, permission: 'READ' } } } as any;

            expect(component.containingPermissionOf(designs)).toBe('FULL');
        });

        // A row directly under the scope root asks treeRoot, which the listing stamps from
        // the root's own marker object.
        it('resolves a root-level file row from the level stamped on the root', () => {
            const treeRoot = { data: { folder: true, permission: 'READ' } } as any;
            const loose = { parent: treeRoot,
                data: { id: 'a.txt', folder: false, name: 'a.txt' } } as any;

            expect(component.containingPermissionOf(loose)).toBe('READ');
        });

        // A listing that carries no self-row leaves treeRoot unanswered — still reachable
        // at a bucket root, e.g. a folder that exists only because keys sit under it has
        // no marker of its own — and the connection maximum is the only answer left.
        it('leaves a root-level file row unanswered where the root carries no level', () => {
            const treeRoot = { data: { folder: true } } as any;
            const loose = { parent: treeRoot,
                data: { id: 'a.txt', folder: false, name: 'a.txt' } } as any;

            expect(component.containingPermissionOf(loose)).toBeUndefined();
        });

        it('gives a top-level folder row the level of the root it sits in, not its own', () => {
            const treeRoot = { data: { folder: true, permission: 'READ' } } as any;
            component.treeRoot = treeRoot;
            const grant = { parent: treeRoot,
                data: { id: 'team/', folder: true, name: 'team', permission: 'FULL' } } as any;
            const unparented = { parent: null,
                data: { id: 'team/', folder: true, name: 'team', permission: 'FULL' } } as any;

            expect(component.parentPermissionOf(grant)).toBe('READ');
            expect(component.parentPermissionOf(unparented)).toBe('READ');
        });

        // Upload, New folder and Paste all resolve their target from selectedNodes[0] — the
        // folder the FIRST selected row sits in — so a read-only row ticked afterwards must
        // not grey them, and must not blame that folder for it either.
        it('greys the location actions inside a folder whose delete is running, and says why', () => {
            scope('FULL');
            const deletions = TestBed.inject(FolderDeletions);
            const team = { id: 'team/', parentId: '', name: 'team', isFolder: true } as ExplorerItem;
            deletions.start({ connectionId: 'c', rootId: 'b' }, team);
            component.onSelectionChange([fileIn(folderNode('team', 'FULL'), 'a.txt', 'FULL')]);

            expect(component.canWriteHere).toBe(false);
            expect(component.locationDenyReason).toBe('team is being deleted. Try again once it has finished.');
            deletions.end({ connectionId: 'c', rootId: 'b' }, team);
            expect(component.canWriteHere).toBe(true);
        });

        it('gates the location actions on the folder the first selected row sits in', () => {
            scope('FULL');
            const designs = folderNode('designs', 'FULL');
            const invoices = folderNode('invoices', 'READ');
            component.onSelectionChange([fileIn(designs, 'logo.png', 'FULL'), fileIn(invoices, 'march.pdf', 'READ')]);

            expect(component.canWriteHere, 'designs/ takes the upload').toBe(true);
            expect(component.locationDenyReason, 'nothing to explain').toBe('');
            expect(component.canDeleteSelection, 'the READ row gates the batch').toBe(false);
            expect(component.selectionDenyReason).toBe('You have read only access to the selected items');
        });

        // The template bound one string to both toolbar inputs, so a Cut greyed by the
        // selection was explained with the location's level and vice versa.
        it('hands the toolbar a reason per scope', () => {
            scope('FULL');
            const designs = folderNode('designs', 'FULL');
            const invoices = folderNode('invoices', 'READ');
            component.onSelectionChange([fileIn(designs, 'logo.png', 'FULL'), fileIn(invoices, 'march.pdf', 'READ')]);
            fixture.detectChanges();

            const toolbar = stampToolbar((component as any).toolbarActionsTemplate);
            expect(toolbar.locationDenyReason, 'designs/ permits the upload').toBe('');
            expect(toolbar.selectionDenyReason)
                .toBe('You have read only access to the selected items');
        });

        it('names the folder the location actions target, not the selection', () => {
            scope('FULL');
            const invoices = folderNode('invoices', 'READ');
            component.onSelectionChange([fileIn(invoices, 'march.pdf', 'READ')]);

            expect(component.canWriteHere).toBe(false);
            expect(component.locationDenyReason).toBe('You have read only access to invoices');
        });

        it('names the bucket when the level comes from the connection rather than a row', () => {
            scope('NONE' as any);
            component.onSelectionChange([]);

            expect(component.locationDenyReason)
                .toBe('You can browse b but not change it');
            expect(component.selectionDenyReason, 'no selection, so the location speaks').toBe('You can browse b but not change it');
        });
    });
});

// A tree row carries its absolute address on data.id, which is what every reach —
// listing, drop target, clipboard, row lookup — reads.
describe('S3ExplorerComponent row addresses', () => {
    let fixture: ComponentFixture<S3ExplorerComponent>;
    let component: S3ExplorerComponent;
    let upload: Mock;

    const scoped = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' } as any;

    const invoices = () => ({
        data: { id: 'team/docs/invoices/', name: 'invoices', folder: true },
    } as any);

    const march = (parent: any) => ({
        parent,
        data: {
            id: 'team/docs/invoices/march.pdf', name: 'march.pdf', folder: false,
        },
    } as any);

    beforeEach(() => {
        upload = vi.fn();
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: {
                        pageAdded$: EMPTY, release: () => { },
                        onSort: () => { }, loadFiles: () => of([]), loadExpandedNodeFiles: () => of([])
                    } },
                { provide: ActionsService, useValue: mockActionsService({
                        filesUpload: { result$: of(), upload }
                    }) },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                ExplorerNavStateService,
            ],
        });

        fixture = TestBed.createComponent(S3ExplorerComponent);
        component = fixture.componentInstance;
        component.storageDescriptor = scoped;
        component.s3ObjectsTreeNodes = [];
    });

    // Without it every top-level id comes out scope-relative, and expanding a folder
    // lists — or deletes from — the bucket root instead.
    it('seeds the tree root with the scope root', () => {
        component.loadFiles();

        expect(component.treeRoot.data.id).toBe('team/docs/');
    });

    // (uploadingFileDrop) is bound on every row, file rows included.
    it('uploads into the folder a dropped file row sits in', () => {
        component.uploadFiles([], march(invoices()));

        expect(upload).toHaveBeenCalled();
        expect(vi.mocked(upload).mock.lastCall[0].keyPrefix).toBe('team/docs/invoices/');
    });

    // An object key may hold characters a UUID never could, and this selector is
    // built inside a requestAnimationFrame where a SyntaxError is invisible.
    it('finds a row whose key contains a quote', () => {
        const id = 'team/docs/say "hi"\\x.txt';
        const row = document.createElement('div');
        row.setAttribute('data-row-id', id);
        (fixture.nativeElement as HTMLElement).appendChild(row);
        const scrolled = vi.spyOn(row, 'scrollIntoView').mockImplementation(() => undefined);
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: any) => { cb(0); return 0; });

        expect(() => (component as any).scrollRowIntoView({ data: { id } })).not.toThrow();
        expect(scrolled).toHaveBeenCalled();
    });
});

describe('S3ExplorerComponent rename results', () => {
    let component: S3ExplorerComponent;
    let explorerService: MockedObject<ExplorerService>;
    let renameResult$: Subject<any>;

    const sd = { connectionId: 'c', rootId: 'b' } as any;
    const parent: any = { data: { id: 'a/', folder: true, name: 'a' } };
    const old: any = { parent, data: { id: 'a/old/', folder: true, name: 'old' } };
    const oldItem = { id: 'a/old/', parentId: 'a/', displayPath: 'a/old/', name: 'old', isFolder: true, extension: '' };

    beforeEach(() => {
        renameResult$ = new Subject<any>();
        explorerService = spyObj<ExplorerService>('ExplorerService', [
            'onSort', 'loadFiles', 'loadExpandedNodeFiles', 'findNode', 'removeNode', 'release'
        ], { pageAdded$: EMPTY });
        explorerService.loadFiles.mockReturnValue(of([]));
        explorerService.loadExpandedNodeFiles.mockReturnValue(of([]));
        explorerService.removeNode.mockReturnValue([]);
        explorerService.findNode.mockImplementation((key: string) => key === 'a/old/' ? old : key === 'a/' ? parent : undefined);

        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: explorerService },
                { provide: ActionsService, useValue: mockActionsService({
                        rename: { result$: renameResult$, openDialog: vi.fn() }
                    }) },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: ConnectorRegistry, useValue: fakeRegistry(fakeConnector()) },
                ExplorerNavStateService,
            ]
        });

        component = TestBed.createComponent(S3ExplorerComponent).componentInstance;
        component.ngOnInit();
        component.storageDescriptor = sd;
        component.treeRoot = { data: { id: '', name: '' }, children: [] };
    });

    it('drops the old row and re-lists the folder it sat in once a rename completes', () => {
        component.onRenamed({ storage: sd, item: oldItem, newId: 'a/new/', complete: true });

        expect(explorerService.removeNode).toHaveBeenCalledWith(component.treeRoot, old);
        expect(explorerService.loadFiles).toHaveBeenCalledWith(sd, component.treeRoot, parent, {});
    });

    it('re-lists the folder after a rename without the loading mask', () => {
        const listing = new Subject<any[]>();
        explorerService.loadFiles.mockReturnValue(listing);

        component.onRenamed({ storage: sd, item: oldItem, newId: 'a/new/', complete: true });

        expect(component.showSpinner).toBeFalsy();
        listing.next([]);
        expect(component.showSpinner).toBeFalsy();
    });

    it('keeps the old row after a partial rename, and still re-lists', () => {
        component.onRenamed({ storage: sd, item: oldItem, newId: 'a/new/', complete: false });

        expect(explorerService.removeNode).not.toHaveBeenCalled();
        expect(explorerService.loadFiles).toHaveBeenCalledWith(sd, component.treeRoot, parent, {});
    });

    it('re-lists the scope root for an item at the top', () => {
        const top = { ...oldItem, id: 'old/', parentId: '', displayPath: 'old/' };

        component.onRenamed({ storage: sd, item: top, newId: 'new/', complete: false });

        expect(explorerService.loadFiles).toHaveBeenCalledWith(sd, component.treeRoot, component.treeRoot, {});
    });

    it('ignores a rename in another storage', () => {
        component.onRenamed({ storage: { connectionId: 'other', rootId: 'b' }, item: oldItem,
            newId: 'a/new/', complete: true });

        expect(explorerService.loadFiles).not.toHaveBeenCalled();
        expect(explorerService.removeNode).not.toHaveBeenCalled();
    });

    it('leaves a same-named row of the other kind in place', () => {
        const file: any = { parent, data: { id: 'a/old', folder: false, name: 'old' } };
        explorerService.findNode.mockImplementation((key: string) => key.startsWith('a/old') ? file : key === 'a/' ? parent : undefined);

        component.onRenamed({ storage: sd, item: oldItem, newId: 'a/new/', complete: true });

        expect(explorerService.removeNode).not.toHaveBeenCalled();
    });

    it('reopens the saved open folders under a renamed folder once its parent is listed', () => {
        const parentListed$ = new Subject<any[]>();
        explorerService.loadFiles.mockReturnValue(parentListed$);

        component.onRenamed({ storage: sd, item: oldItem, newId: 'a/new/', complete: true });
        expect(explorerService.loadExpandedNodeFiles).not.toHaveBeenCalled();
        parentListed$.next([]);

        expect(explorerService.loadExpandedNodeFiles).toHaveBeenCalledWith(sd, component.treeRoot, 'a/new/', {});
    });

    it('reopens nothing after a partial rename or a file rename', () => {
        component.onRenamed({ storage: sd, item: oldItem, newId: 'a/new/', complete: false });
        component.onRenamed({ storage: sd, item: { ...oldItem, id: 'a/old', isFolder: false },
            newId: 'a/new', complete: true });

        expect(explorerService.loadExpandedNodeFiles).not.toHaveBeenCalled();
    });

    it('listens for rename results once initialised', () => {
        renameResult$.next({ storage: sd, item: oldItem, newId: 'a/new/', complete: true });

        expect(explorerService.loadFiles).toHaveBeenCalledWith(sd, component.treeRoot, parent, {});
    });
});

describe('S3ExplorerComponent rename of a folder with nothing open in it', () => {
    let component: S3ExplorerComponent;
    const sd = { connectionId: 'c', rootId: 'b' } as any;
    const row = (id: string, isFolder: boolean) => ({ id, parentId: '', displayPath: id, name: id.replace('/', ''), isFolder, extension: isFolder ? '' : 'txt' });

    beforeEach(() => {
        const connector = fakeConnector();
        connector.listItems.mockReturnValue(of({ rows: [row('new/', true), row('keep.txt', false)] }));

        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: {
                        saveExpandedPath: () => { }, removeExpandedPath: () => { },
                        getAllExpandedPaths: () => [], isPathExpanded: () => false
                    } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ActionsService, useValue: mockActionsService() },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                ExplorerNavStateService,
            ]
        });

        component = TestBed.createComponent(S3ExplorerComponent).componentInstance;
        component.storageDescriptor = sd;
        component.treeRoot = { data: { id: '', name: '' }, children: [] };
        component.treeRoot.children.push({ parent: component.treeRoot, data: { id: 'old/', name: 'old', folder: true } });
    });

    it('keeps showing the re-listed rows', () => {
        component.onRenamed({ storage: sd, item: { ...row('old/', true), name: 'old' }, newId: 'new/', complete: true });

        expect(component.s3ObjectsTreeNodes.map(node => node.data.id)).toEqual(['new/', 'keep.txt']);
    });
});

describe('S3ExplorerComponent keyboard host', () => {
    let component: S3ExplorerComponent;
    let handleItemMenuClick: Mock;
    let open: Mock;

    function node(id: string, name: string, children: any[] = [], parent: any = null): any {
        const n: any = { data: { id, name, folder: children.length > 0 }, children, parent };
        children.forEach(c => c.parent = n);
        return n;
    }

    beforeEach(() => {
        handleItemMenuClick = vi.fn();
        open = vi.fn();
        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: { pageAdded$: EMPTY, release: () => { }, onSort: () => { }, loadFiles: () => of([]), loadExpandedNodeFiles: () => of([]) } },
                { provide: ActionsService, useValue: mockActionsService({ handleItemMenuClick, open }) },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                ExplorerNavStateService,
            ]
        });
        component = TestBed.createComponent(S3ExplorerComponent).componentInstance;
        component.storageDescriptor = { connectionId: 'c', rootId: 'b' } as any;
    });

    it('ticks through the same selection the checkboxes use', () => {
        const a = node('b/a.txt', 'a.txt');
        component.keyboardHost.setTicked(a, true);
        expect(component.selectedNodes).toEqual([a]);
        expect(component.keyboardHost.hasTicks()).toBe(true);
        component.keyboardHost.clearTicks();
        expect(component.selectedNodes).toEqual([]);
    });

    it('refuses a row already covered by its ticked folder', () => {
        const child = node('b/d/x.txt', 'x.txt');
        const dir = node('b/d/', 'd', [child]);
        component.keyboardHost.setTicked(dir, true);
        expect(component.keyboardHost.tickRefusal(child)).toBe('Already selected with its folder');
        expect(component.keyboardHost.tickRefusal(dir)).toBeNull();
    });

    // The table's rows in the order on screen, as Enter walks them.
    function render(...nodes: any[]): void {
        (component as any).treeTable = { serializedValue: nodes.map(n => ({ node: n, parent: n.parent })) };
    }

    // Through open(), which downloads instead where the connector withdraws viewing.
    it('opens a file the way a double-click in the Explorer does', () => {
        const a = node('b/a.txt', 'a.txt');
        render(a);
        component.keyboardHost.open(a);
        expect(open).toHaveBeenCalledWith(component.storageDescriptor, toExplorerItem(a, component.storageDescriptor), [toExplorerItem(a, component.storageDescriptor)]);
    });

    // Next and Previous in the viewer walk the rows of the opened file's own level, as shown.
    it('hands the viewer the rows beside it, in the order on screen, and no others', () => {
        const b = node('b/d/b.txt', 'b.txt');
        const a = node('b/d/a.txt', 'a.txt');
        const x = node('b/d/e/x.txt', 'x.txt');
        const sub = node('b/d/e/', 'e', [x]);
        const d = node('b/d/', 'd', [b, sub, a]);
        render(d, b, sub, x, a);

        component.keyboardHost.open(a);

        expect(vi.mocked(open).mock.lastCall[2].map((item: any) => item.name))
            .toEqual(['b.txt', 'e', 'a.txt']);
    });

    // The menu's View walks the same rows as a double-click or Enter on the row.
    it('offers the menu the same rows beside it', () => {
        const b = node('b/d/b.txt', 'b.txt');
        const a = node('b/d/a.txt', 'a.txt');
        const d = node('b/d/', 'd', [b, a]);
        render(d, b, a);
        const events: any[] = [];
        component.itemMenuRequests.subscribe(e => events.push(e));

        component.onItemMenu(new MouseEvent('click'), a);

        expect(events[0].siblings().map((item: any) => item.name)).toEqual(['b.txt', 'a.txt']);
    });

    describe('double-click', () => {
        const dblclick = (target: Element = document.body) => ({ target }) as unknown as MouseEvent;

        it('opens a file', () => {
            const a = node('b/a.txt', 'a.txt');
            component.onRowDblClick(dblclick(), a);
            expect(open).toHaveBeenCalled();
        });

        it('opens and closes a folder rather than viewing it', () => {
            const dir = node('b/d/', 'd', [node('b/d/x.txt', 'x.txt')]);
            component.onRowDblClick(dblclick(), dir);
            expect(dir.expanded).toBe(true);
            component.onRowDblClick(dblclick(), dir);
            expect(dir.expanded).toBe(false);
            expect(handleItemMenuClick).not.toHaveBeenCalled();
        });

        it('leaves a double-click on the checkbox or the row menu alone', () => {
            const cell = document.createElement('td');
            cell.setAttribute('data-no-row-action', '');
            const inner = cell.appendChild(document.createElement('span'));

            component.onRowDblClick(dblclick(inner), node('b/a.txt', 'a.txt'));

            expect(handleItemMenuClick).not.toHaveBeenCalled();
        });
    });

    it('expands and collapses a folder through the same handlers as the toggler', () => {
        const dir = node('b/d/', 'd', [node('b/d/x.txt', 'x.txt')]);
        vi.spyOn(component, 'onNodeExpand').mockImplementation(() => undefined);
        vi.spyOn(component, 'onNodeCollapse').mockImplementation(() => undefined);
        component.keyboardHost.tree!.setExpanded(dir, true);
        expect(dir.expanded).toBe(true);
        expect(component.onNodeExpand).toHaveBeenCalledWith(expect.objectContaining({ node: dir }));
        component.keyboardHost.tree!.setExpanded(dir, false);
        expect(dir.expanded).toBe(false);
        expect(component.onNodeCollapse).toHaveBeenCalledWith(expect.objectContaining({ node: dir }));
    });

    it('names a row by its parent node id', () => {
        const child = node('b/d/x.txt', 'x.txt');
        node('b/d/', 'd', [child]);
        expect(component.keyboardHost.tree!.parentId(child)).toBe('b/d/');
    });

    it('has no rows before the table renders', () => {
        expect(component.keyboardHost.rows()).toEqual([]);
    });
});

describe('S3ExplorerComponent current row in the rendered tree', () => {
    let fixture: ComponentFixture<S3ExplorerComponent>;
    let component: S3ExplorerComponent;
    let nav: ExplorerNavStateService;
    let listing: Subject<TreeNode<S3ObjectNode>[]>;
    let created: Subject<WithStorage<S3Object>>;
    let built: TreeNode<S3ObjectNode>[];
    let panes: {
        focusedId: string;
    };

    function list(...ids: string[]): TreeNode<S3ObjectNode>[] {
        return ids.map(id => ({ leaf: true, data: { id, name: id, extension: 'txt', folder: false } }));
    }

    function press(key: string, init: KeyboardEventInit = {}): void {
        const table: HTMLElement = fixture.nativeElement.querySelector('table[data-keyboard-list]');
        table.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
        fixture.detectChanges();
    }

    function open(sd: ConnectionScope, rows: TreeNode<S3ObjectNode>[]): void {
        nav.setStorageDescriptor(sd);
        fixture.detectChanges();
        listing.next(rows);
        fixture.detectChanges();
    }

    beforeEach(() => {
        listing = new Subject();
        created = new Subject();
        built = [];
        panes = { focusedId: 'p1' };
        TestBed.configureTestingModule({
            imports: [CommonModule, FormsModule, TreeTableModule, CheckboxModule],
            declarations: [S3ExplorerComponent, FileDatePipe, CurrentRowDirective, MockFilesizePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: {
                        pageAdded$: EMPTY, release: () => { },
                        onSort: () => { },
                        loadExpandedNodeFiles: () => of([]),
                        loadFiles: () => listing.pipe(take(1)),
                        findNode: () => null,
                        buildTree: () => built,
                    } },
                { provide: ActionsService, useValue: mockActionsService({ createFolder: { result$: created } }) },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: ConnectorRegistry, useValue: fakeRegistry(fakeConnector()) },
                { provide: ExplorerPanesService, useValue: panes },
                { provide: PANE_ID, useValue: 'p1' },
                ExplorerNavStateService,
            ]
        });
        fixture = TestBed.createComponent(S3ExplorerComponent);
        component = fixture.componentInstance;
        nav = TestBed.inject(ExplorerNavStateService);
        vi.spyOn(component, 'setVirtualScrollItemSize').mockImplementation(() => undefined);
        giveFixtureAHeight(fixture);
        fixture.detectChanges();
        open({ connectionId: 'c1', rootId: 'b' }, list('a', 'b', 'c'));
    });

    it('keeps the same rows across a tick and a plain change-detection pass', () => {
        const rows = component.keyboardHost.rows();
        expect(rows.map(r => r.data.id)).toEqual(['a', 'b', 'c']);
        component.toggleNode(rows[1], true);
        fixture.detectChanges();
        expect(component.keyboardHost.rows()).toBe(rows);
    });

    it('keeps the current row when the same tree is refreshed', () => {
        press('End');
        expect(component.cursor!.model.current).toBe('c');
        component.loadFiles();
        fixture.detectChanges();
        listing.next(list('x', 'a', 'b', 'c'));
        fixture.detectChanges();
        expect(component.cursor!.model.current).toBe('c');
    });

    it('makes the renamed item current', () => {
        press('ArrowDown');
        component.onRenamed({
            storage: { connectionId: 'c1', rootId: 'b' },
            item: { id: 'b', parentId: '', displayPath: 'b', name: 'b', isFolder: false, extension: 'txt' },
            newId: 'z',
            complete: true,
        });
        listing.next(list('a', 'c', 'z'));
        fixture.detectChanges();
        expect(component.cursor!.model.current).toBe('z');
    });

    it('makes a new folder current', () => {
        built = [...list('a', 'b', 'c'), { data: { id: 'n/', name: 'n', extension: '', folder: true } }];
        created.next({ key: 'n/', storage: { connectionId: 'c1', rootId: 'b' } } as WithStorage<S3Object>);
        fixture.detectChanges();
        expect(component.cursor!.model.current).toBe('n/');
    });

    it('leaves the current row alone when another pane renamed the item', () => {
        panes.focusedId = 'p2';
        component.onRenamed({
            storage: { connectionId: 'c1', rootId: 'b' },
            item: { id: 'b', parentId: '', displayPath: 'b', name: 'b', isFolder: false, extension: 'txt' },
            newId: 'z',
            complete: true,
        });
        listing.next(list('a', 'c', 'z'));
        fixture.detectChanges();
        expect(component.cursor!.model.current).toBe('a');
    });

    it('leaves the current row alone when another pane created the folder', () => {
        panes.focusedId = 'p2';
        built = [...list('a', 'b', 'c'), { data: { id: 'n/', name: 'n', extension: '', folder: true } }];
        created.next({ key: 'n/', storage: { connectionId: 'c1', rootId: 'b' } } as WithStorage<S3Object>);
        fixture.detectChanges();
        expect(component.cursor!.model.current).toBe('a');
    });

    it('starts from the top when another connection is opened', () => {
        press('End');
        open({ connectionId: 'c2', rootId: 'b' }, list('x', 'a', 'b', 'c'));
        expect(component.cursor!.model.current).toBe('x');
    });

    it('starts from the top when another bucket is opened', () => {
        press('End');
        open({ connectionId: 'c1', rootId: 'other' }, list('x', 'a', 'b', 'c'));
        expect(component.cursor!.model.current).toBe('x');
    });

    function folderWithChildren(): TreeNode<S3ObjectNode> {
        return {
            data: { id: 'd/', name: 'd', extension: '', folder: true },
            children: list('d/x', 'd/y'),
        };
    }

    function row(id: string): HTMLElement {
        return fixture.nativeElement.querySelector(`tr[data-row-id="${id}"]`);
    }

    const selected = (id: string) => row(id).classList.contains('p-treetable-row-selected');
    const clickName = (id: string) => {
        row(id).querySelectorAll('td')[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
        fixture.detectChanges();
    };
    const clickInput = async (input: HTMLElement) => {
        await fixture.whenStable();
        input.click();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
    };

    // A plain click selects that row alone and never toggles it, a checkbox toggles,
    // and select-all takes every row: through the rendered PrimeNG checkboxes, not the handlers.
    it('selects by row click, row checkbox and select-all', async () => {
        clickName('a');
        expect(selected('a')).toBe(true);
        clickName('a');
        expect.soft(selected('a'), 'a second click keeps it').toBe(true);
        clickName('b');
        expect(selected('b')).toBe(true);
        expect.soft(selected('a')).toBe(false);
        press('Escape');
        expect(selected('b')).toBe(false);

        const checkbox = () => row('a').querySelector<HTMLElement>('.p-checkbox-input')!;
        await clickInput(checkbox());
        expect(selected('a')).toBe(true);
        await clickInput(checkbox());
        expect(selected('a')).toBe(false);

        const selectAll = () => fixture.nativeElement
            .querySelector('[data-testid="explorer-select-all"] .p-checkbox-input') as HTMLElement;
        await clickInput(selectAll());
        expect.soft(['a', 'b', 'c'].map(selected)).toEqual([true, true, true]);
        await clickInput(selectAll());
        expect.soft(['a', 'b', 'c'].map(selected)).toEqual([false, false, false]);
    });

    // The folder is the selection; the child only reflects it, so its checkbox cannot be clicked.
    it('shows the loaded children of a ticked folder as covered', async () => {
        const dir = folderWithChildren();
        component.loadFiles();
        fixture.detectChanges();
        listing.next([dir, ...list('a')]);
        fixture.detectChanges();
        component.keyboardHost.tree!.setExpanded(dir, true);
        fixture.detectChanges();

        await clickInput(row('d/').querySelector<HTMLElement>('.p-checkbox-input')!);

        expect(component.selectedNodes.map(n => n.data.id)).toEqual(['d/']);
        expect(selected('d/x')).toBe(true);
        expect(row('d/x').querySelector('.p-checkbox')!.classList).toContain('p-disabled');
    });

    // The class alone would pass with the component's stylesheet never registered.
    it('dims a cut row and what a cut folder holds, and undims them when the clipboard clears', () => {
        const dir = folderWithChildren();
        component.loadFiles();
        fixture.detectChanges();
        listing.next([dir, ...list('a', 'b')]);
        fixture.detectChanges();
        component.keyboardHost.tree!.setExpanded(dir, true);
        fixture.detectChanges();
        const clipboard = TestBed.inject(ActionsService).clipboard;
        const sd = nav.storageDescriptor;
        const dimmed = () => ['d/', 'd/x', 'a', 'b'].filter(id => row(id).classList.contains('is-cut'));

        clipboard.set(sd, [toExplorerItem(component.keyboardHost.rows()[3], sd)], 'move');
        fixture.detectChanges();
        expect(dimmed()).toEqual(['a']);
        expect(getComputedStyle(row('a')).opacity).toBe('0.55');
        expect(getComputedStyle(row('b')).opacity).toBe('1');

        clipboard.set(sd, [toExplorerItem(dir, sd)], 'move');
        fixture.detectChanges();
        expect(dimmed()).toEqual(['d/', 'd/x']);

        clipboard.clear();
        fixture.detectChanges();
        expect(dimmed()).toEqual([]);
    });

    it('gives rows treegrid ARIA and keeps their controls out of the Tab order', () => {
        const dir = folderWithChildren();
        component.loadFiles();
        fixture.detectChanges();
        listing.next([dir, ...list('a')]);
        fixture.detectChanges();

        expect(row('d/').getAttribute('aria-level')).toBe('1');
        expect(row('d/').getAttribute('aria-expanded')).toBe('false');
        expect(row('a').hasAttribute('aria-expanded')).toBe(false);
        expect(row('a').getAttribute('aria-selected')).toBe('false');
        expect(row('a').hasAttribute('tabindex')).toBe(false);
        expect(row('a').querySelector('p-checkbox input').getAttribute('tabindex')).toBe('-1');
        expect(row('a').querySelector('.row-kebab').getAttribute('tabindex')).toBe('-1');

        component.toggleNode(component.keyboardHost.rows()[1], true);
        component.keyboardHost.tree!.setExpanded(dir, true);
        fixture.detectChanges();

        expect(row('a').getAttribute('aria-selected')).toBe('true');
        expect(row('d/').getAttribute('aria-expanded')).toBe('true');
        expect(row('d/x').getAttribute('aria-level')).toBe('2');
        expect(row('d/x').hasAttribute('tabindex')).toBe(false);
    });

    it('expands a folder and steps into its first child with the right arrow', () => {
        component.loadFiles();
        fixture.detectChanges();
        listing.next([folderWithChildren(), ...list('a')]);
        fixture.detectChanges();
        press('Home');
        expect(component.cursor!.model.current).toBe('d/');

        press('ArrowRight');
        press('ArrowRight');

        expect(component.keyboardHost.rows().map(r => r.data.id)).toEqual(['d/', 'd/x', 'd/y', 'a']);
        expect(component.cursor!.model.current).toBe('d/x');
    });

    it('gives back the ticked rows a folder covered when a Shift run goes back off it', () => {
        component.loadFiles();
        fixture.detectChanges();
        listing.next([folderWithChildren(), ...list('a')]);
        fixture.detectChanges();
        component.keyboardHost.tree!.setExpanded(component.keyboardHost.rows()[0], true);
        fixture.detectChanges();
        component.cursor!.model.setCurrent('d/y');

        press('ArrowUp', { shiftKey: true });
        press('ArrowUp', { shiftKey: true });
        expect(component.selectedNodes.map(n => n.data.id)).toEqual(['d/']);
        press('ArrowDown', { shiftKey: true });

        expect(component.selectedNodes.map(n => n.data.id).sort()).toEqual(['d/x', 'd/y']);
    });
});

describe('S3ExplorerComponent keyboard actions', () => {
    let component: S3ExplorerComponent;
    let actions: any;
    let current: any;

    const sd = { connectionId: 'c', rootId: 'b' } as ConnectionScope;

    function folderNode(id: string, parent: any, permission?: PlacePermission): any {
        return { parent, data: { id, folder: true, name: id.replace(/\/$/, '').split('/').pop(), permission }, children: [] };
    }

    function fileNode(id: string, parent: any, permission?: PlacePermission): any {
        return { parent, data: { id, folder: false, name: id.split('/').pop(), permission } };
    }

    const ids = () => component.actionTarget.rows().map(r => r.item.id);
    const run = (action: CommandAction) => component.actionTarget.run(action, component.actionTarget.rows());

    beforeEach(() => {
        actions = mockActionsService({
            delete: { changes$: of(), delete: vi.fn() },
            createFolder: { result$: of(), openCreateFolderDialog: vi.fn() },
            handleItemMenuClick: vi.fn(),
            downloadFiles: { download: vi.fn() },
        });
        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: { pageAdded$: EMPTY, release: () => { }, onSort: () => { }, loadFiles: () => of([]), loadExpandedNodeFiles: () => of([]) } },
                { provide: ActionsService, useValue: actions },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: ConnectorRegistry, useValue: fakeRegistry(fakeConnector()) },
                ExplorerNavStateService,
            ],
        });
        component = TestBed.createComponent(S3ExplorerComponent).componentInstance;
        component.storageDescriptor = sd;
        component.treeRoot = { data: { id: '', name: '', folder: true }, children: [] } as any;
        component.s3ObjectsTreeNodes = [];
        current = null;
        component.cursor = { currentRow: () => current, reset: () => { } } as any;
    });

    it('registers with its pane, and leaves when destroyed', () => {
        const registry = (TestBed.inject(ExplorerToolbarSlotService) as any).registry;
        component.ngOnInit();
        expect(registry.actionTargetFor('pane-under-test')).toBe(component.actionTarget);
        component.ngOnDestroy();
        expect(registry.actionTargetFor('pane-under-test')).toBeNull();
    });

    it('acts on the ticked rows, else the current row, with each row\'s parent level', () => {
        const docs = folderNode('docs/', component.treeRoot, 'READ');
        const a = fileNode('docs/a.txt', docs);
        expect(component.actionTarget.rows()).toEqual([]);
        current = a;
        expect(component.actionTarget.rows()).toEqual([
            { item: expect.objectContaining({ id: 'docs/a.txt' }), parentPermission: 'READ' } as any,
        ]);
        expect(component.actionTarget.ticked(), 'the menu never takes the current row alone').toEqual([]);
        component.onSelectionChange([docs]);
        expect(ids()).toEqual(['docs/']);
        expect(component.actionTarget.ticked().map(r => r.item.id)).toEqual(['docs/']);
    });

    it('acts on the current row once the tree table has rendered it', () => {
        // PrimeNG's TreeTable sets each top-level node's parent to null when it renders.
        const docs = folderNode('docs/', null);
        const a = fileNode('docs/a.txt', docs);
        docs.children = [a];
        component.treeRoot.children = [docs];

        current = a;
        expect(ids()).toEqual(['docs/a.txt']);
        current = docs;
        expect(ids()).toEqual(['docs/']);
        current = fileNode('z.txt', null);
        expect(ids()).toEqual([]);
    });

    it('acts on a ticked folder alone, not on the rows that look ticked under it', () => {
        const docs = folderNode('docs/', component.treeRoot);
        component.onSelectionChange([docs]);
        current = fileNode('docs/a.txt', docs);
        expect(ids()).toEqual(['docs/']);
    });

    it('acts on nothing while the tree reloads', () => {
        const a = fileNode('a.txt', component.treeRoot);
        component.s3ObjectsTreeNodes = [a];
        current = a;
        expect(ids()).toEqual(['a.txt']);

        component.treeRoot = { data: { id: '', name: '', folder: true }, children: [] } as any;
        component.s3ObjectsTreeNodes = null;

        expect(component.actionTarget.rows()).toEqual([]);
        run('selectAll');
        expect(component.selectedNodes).toEqual([]);
        expect(component.actionTarget.refusal('paste', [])).toBe('');
        expect(component.actionTarget.refusal('newFolder', [])).toBe('');
        run('paste');
        run('newFolder');
        expect(actions.paste.paste).not.toHaveBeenCalled();
        expect(actions.createFolder.openCreateFolderDialog).not.toHaveBeenCalled();
    });

    // Zoom and Webex rows are FULL, yet the connector never takes a write.
    it('refuses New folder on a connector that never writes, at FULL', () => {
        (TestBed.inject(ConnectorRegistry).for(sd).capabilities as Mock).mockReturnValue({ ...FAKE_CAPABILITIES, write: false });
        component.storageDescriptor = { ...sd, connector: 'zoom' };
        current = folderNode('docs/', component.treeRoot, 'FULL');

        expect(component.actionTarget.refusal('newFolder', []))
            .toBe('This Zoom connection is read-only. Make changes in Zoom itself.');
    });

    it('runs each action through the toolbar\'s handlers', () => {
        current = fileNode('docs/a.txt', folderNode('docs/', component.treeRoot));
        run('rename');
        run('delete');
        run('cut');
        run('properties');

        const item = expect.objectContaining({ id: 'docs/a.txt' });
        expect(actions.rename.openDialog).toHaveBeenCalledWith({ storageDescriptor: sd, item });
        expect(actions.delete.delete).toHaveBeenCalledWith({ storageDescriptor: sd, items: [item], forGood: false });
        expect(actions.clipboard.contents?.action).toBe('move');
        expect(actions.handleItemMenuClick).toHaveBeenCalledWith({ action: 'properties', storageDescriptor: sd, item });
    });

    it('pastes and makes folders where the current row sits, or at the top with none', () => {
        run('paste');
        run('newFolder');
        const docs = folderNode('docs/', component.treeRoot);
        current = fileNode('docs/a.txt', docs);
        run('paste');
        run('newFolder');
        current = docs;
        run('paste');

        expect(vi.mocked(actions.paste.paste).mock.calls.map((a: any[]) => a[0].prefix)).toEqual(['', 'docs/', 'docs/']);
        expect(vi.mocked(actions.createFolder.openCreateFolderDialog).mock.calls.map((a: any[]) => a[0].key))
            .toEqual(['', 'docs/']);
    });

    it('opens the upload dialog where the current row sits, and downloads and refreshes', () => {
        run('upload');
        expect(component.uploadDialogVisible).toBe(true);
        expect(component.uploadTargetPrefix).toBe('');
        const docs = folderNode('docs/', component.treeRoot);
        current = fileNode('docs/a.txt', docs);
        run('upload');
        expect(component.uploadTargetPrefix).toBe('docs/');

        run('download');
        expect(actions.downloadFiles.download).toHaveBeenCalledWith(sd, [expect.objectContaining({ id: 'docs/a.txt' })]);

        const load = vi.spyOn(component, 'loadFiles').mockImplementation(() => undefined);
        run('refresh');
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('writes a menu pick around the first ticked row, as the toolbar does, never the current row', () => {
        const docs = folderNode('docs/', component.treeRoot);
        const logs = folderNode('logs/', component.treeRoot);
        current = fileNode('docs/a.txt', docs);
        component.actionTarget.run('newFolder', [], 'menu');
        component.onSelectionChange([fileNode('logs/b.txt', logs)]);
        component.actionTarget.run('upload', [], 'menu');
        expect(vi.mocked(actions.createFolder.openCreateFolderDialog).mock.calls.map((a: any[]) => a[0].key)).toEqual(['']);
        expect(component.uploadTargetPrefix).toBe('logs/');
    });

    it('ticks every top-level row', () => {
        const a = fileNode('a.txt', component.treeRoot);
        const b = folderNode('b/', component.treeRoot);
        component.s3ObjectsTreeNodes = [a, b];
        run('selectAll');
        expect(component.selectedNodes).toEqual([a, b]);
    });

    it('resolves the destination against the connection maximum', () => {
        component.storageDescriptor = { ...sd, permission: 'READ' };
        const target = component.actionTarget;
        current = fileNode('docs/a.txt', folderNode('docs/', component.treeRoot));
        expect(target.refusal('paste', target.rows())).toBe('You have read only access to docs');
        expect(target.refusal('newFolder', target.rows())).toBe('You have read only access to docs');

        current = fileNode('docs/a.txt', folderNode('docs/', component.treeRoot, 'WRITE'));
        expect(target.refusal('newFolder', target.rows())).toBeNull();
    });

    it('refuses to paste or make a folder beside a rendered top-level file of a read-only scope root', () => {
        component.storageDescriptor = { ...sd, rootPrefix: 'team/' } as ConnectionScope;
        component.treeRoot = { data: { id: 'team/', name: '', folder: true, permission: 'READ' }, children: [] } as any;
        const a = fileNode('team/a.txt', null);
        component.treeRoot.children = [a];
        current = a;

        const target = component.actionTarget;
        expect(target.refusal('paste', target.rows())).toMatch(/read only access/);
        expect(target.refusal('newFolder', target.rows())).toMatch(/read only access/);
    });

    describe('agrees with the toolbar', () => {
        function toolbar(): ExplorerActionsComponent {
            // Only its reasons are read, so no host is laid out and no key platform matters.
            return Object.assign(TestBed.runInInjectionContext(() => new ExplorerActionsComponent(new ElementRef(document.createElement('div')), TestBed.inject(NgZone), 'other', false)), {
                caps: component.caps,
                selectionCount: component.selectedNodes.length,
                canWriteHere: component.canWriteHere,
                canDeleteSelection: component.canDeleteSelection,
                locationDenyReason: component.locationDenyReason,
                selectionDenyReason: component.selectionDenyReason,
                renameDenyReason: component.renameDenyReason,
                pasteAvailable: component.pasteAvailable,
            });
        }

        const cases: {
            what: string;
            connection?: PlacePermission;
            held?: boolean;
            nodes: () => any[];
        }[] = [
            { what: 'one file', nodes: () => [fileNode('a.txt', component.treeRoot)] },
            { what: 'one file with the clipboard full', held: true, nodes: () => [fileNode('a.txt', component.treeRoot)] },
            { what: 'two rows, one read-only',
                nodes: () => [fileNode('a.txt', component.treeRoot), fileNode('b.txt', component.treeRoot, 'READ')] },
            { what: 'a file in a read-only folder',
                nodes: () => [fileNode('docs/a.txt', folderNode('docs/', component.treeRoot, 'READ'), 'FULL')] },
            { what: 'a file in a folder of a read-only connection', connection: 'READ',
                nodes: () => [fileNode('docs/a.txt', folderNode('docs/', component.treeRoot))] },
        ];

        for (const c of cases) {
            it(`for ${c.what}`, () => {
                component.storageDescriptor = { ...sd, permission: c.connection };
                component.caps = (component as any).capsFor(component.storageDescriptor);
                if (c.held) {
                    actions.clipboard.set(sd, [toExplorerItem(fileNode('z.txt', component.treeRoot), sd)], 'copy');
                    component.pasteAvailable = true;
                }
                const nodes = c.nodes();
                component.onSelectionChange(nodes);
                current = nodes[0];
                const rows = component.actionTarget.rows();
                const bar = toolbar();
                const key = (action: CommandAction) => component.actionTarget.refusal(action, rows) ?? '';

                expect(key('rename'), 'rename').toBe(bar.renameReason);
                expect(key('delete'), 'delete').toBe(bar.destructiveReason);
                expect(key('cut'), 'cut').toBe(bar.destructiveReason);
                expect(key('copy'), 'copy').toBe(bar.selectionRequiredReason);
                expect(key('paste'), 'paste').toBe(bar.pasteReason);
                expect(key('newFolder'), 'newFolder').toBe(bar.locationReason);
            });
        }
    });
});

describe('S3ExplorerComponent rows a move or delete took away', () => {
    let component: S3ExplorerComponent;
    let explorerService: ExplorerService;
    let connector: MockedObject<Connector>;
    let changes$: Subject<ExplorerChange>;
    let deleteChanges$: Subject<ExplorerChange>;
    let foldersLeft$: Subject<FoldersLeft>;
    let moved$: Subject<any>;
    let renamed$: Subject<RenameResult>;

    const sd = { connectionId: 'c', rootId: 'b' } as any;
    const folderRow = (id: string): ExplorerItem => ({
        id, parentId: parentOf(id), displayPath: id, name: id.replace(/\/$/, '').split('/').pop()!,
        isFolder: true, extension: ''
    });

    function build(...keys: string[]): void {
        component.treeRoot = { data: { id: '', name: '' } as any, children: [] };
        component.s3ObjectsTreeNodes = [...explorerService.buildTree(sd, component.treeRoot, keys.map(key => ({ bucket: 'b', key, size: 1, lastModified: '2026-01-01T00:00:00Z' })))];
    }

    const node = (key: string) => explorerService.findNode(key, component.treeRoot, sd);

    /** The removals out of `sd` have ended, leaving these folders. */
    const removalsEnded = (...folderIds: string[]) => foldersLeft$.next({ storage: sd, folderIds });

    /** What the server holds once the folders have gone: `keep.txt` at the root, nothing else. */
    function rootKeeps(): void {
        connector.listItems.mockImplementation((_sd: any, id: string) => of({ rows: id === ''
                ? [{ id: 'keep.txt', parentId: '', displayPath: 'keep.txt', name: 'keep.txt', isFolder: false, extension: 'txt', size: 1 }]
                : [] }));
    }

    const fileRow = (id: string): ExplorerItem => ({
        id, parentId: parentOf(id), displayPath: id, name: id.split('/').pop()!, isFolder: false, extension: ''
    });

    /** A file leaving `storage`: a move's, or with `staged`/`deleted` a delete's. */
    function left(key: string, storage: any = sd, extra: Partial<ExplorerChange> = {}): void {
        changes$.next({ storage, parentId: parentOf(key), entryIsFolder: false,
            entry: { row: fileRow(key), gone: true }, ...extra });
    }

    /** An Undo putting `key` back, as DeleteObjectService publishes it on its own changes$. */
    function undone(key: string, storage: any = sd): void {
        const change: ExplorerChange = { storage, parentId: parentOf(key), entryIsFolder: false, staged: true,
            entry: { row: { ...fileRow(key), size: 1 } } };
        deleteChanges$.next(change);
        changes$.next(change);
    }

    /** The move's result for one object, which names its source too. */
    function resultOf(key: string): void {
        moved$.next({ moved: true, source: sd, destination: { connectionId: 'c', rootId: 'elsewhere' },
            sourceObject: { bucket: 'b', key, size: 1 }, destinationObject: { bucket: 'elsewhere', key, size: 1 } });
    }

    beforeEach(() => {
        connector = fakeConnector();
        explorerService = new ExplorerService(fakeRegistry(connector), { isPathExpanded: () => false, saveExpandedPath: () => { } } as any);
        changes$ = new Subject<ExplorerChange>();
        deleteChanges$ = new Subject<ExplorerChange>();
        foldersLeft$ = new Subject<FoldersLeft>();
        moved$ = new Subject<any>();
        renamed$ = new Subject<RenameResult>();

        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            declarations: [S3ExplorerComponent, FileDatePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: { saveExpandedPath: () => { }, removeExpandedPath: () => { } } },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: explorerService },
                { provide: ActionsService, useValue: mockActionsService({
                        changes$, foldersLeft$, copyMove: { result$: moved$ },
                        delete: { changes$: deleteChanges$ },
                        rename: { result$: renamed$, openDialog: vi.fn() }
                    }) },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                ExplorerNavStateService,
            ],
        });

        component = TestBed.createComponent(S3ExplorerComponent).componentInstance;
        component.storageDescriptor = sd;
        component.ngOnInit();
        component.storageDescriptor = sd;
    });

    it('removes a moved folder\'s row once it is named gone', () => {
        build('photos/1.jpg', 'keep.txt');

        changes$.next({ storage: sd, parentId: '', entryIsFolder: true,
            entry: { row: folderRow('photos/'), gone: true } });

        expect(node('photos/')).toBeUndefined();
        expect(node('keep.txt')).toBeDefined();
    });

    it('removes each file of a move as it leaves', () => {
        build('photos/1.jpg', 'photos/2.jpg');

        left('photos/1.jpg');

        expect(node('photos/1.jpg')).toBeUndefined();
        expect(node('photos/2.jpg')).toBeDefined();
        expect(node('photos/'), 'a file still sits in it').toBeDefined();
    });

    // What leaves arrives on changes$, as it does for the file list and the folder tree.
    it('removes nothing on the move\'s result, which shows only where it landed', () => {
        build('photos/1.jpg');

        resultOf('photos/1.jpg');

        expect(node('photos/1.jpg')).toBeDefined();
    });

    it('ignores a removal from another bucket', () => {
        build('photos/1.jpg');

        left('photos/1.jpg', { connectionId: 'other', rootId: 'elsewhere' });

        expect(node('photos/1.jpg')).toBeDefined();
    });

    it('takes a deleted file away once, when its delete is staged and again when it is sent', () => {
        build('a/x.txt', 'a/y.txt');
        vi.spyOn(explorerService, 'removeNode');

        left('a/x.txt', sd, { staged: true });
        expect(node('a/x.txt'), 'gone while its Undo waits').toBeUndefined();
        left('a/x.txt', sd, { deleted: true });

        expect(explorerService.removeNode).toHaveBeenCalledTimes(1);
        expect(node('a/x.txt')).toBeUndefined();
        expect(node('a/y.txt')).toBeDefined();
    });

    it('takes a file away once when its delete went straight to the server', () => {
        build('a/x.txt', 'a/y.txt');
        vi.spyOn(explorerService, 'removeNode');

        left('a/x.txt', sd, { deleted: true });

        expect(explorerService.removeNode).toHaveBeenCalledTimes(1);
        expect(node('a/x.txt')).toBeUndefined();
    });

    it('puts a staged file back on Undo', () => {
        build('a/x.txt', 'a/y.txt');

        left('a/x.txt', sd, { staged: true });
        undone('a/x.txt');

        expect(node('a/x.txt')).toBeDefined();
    });

    // On the shared stream an entry not gone is also an upload's or a copy's, which arrive elsewhere.
    it('puts back only what the delete service brings back', () => {
        build('a/x.txt');

        changes$.next({ storage: sd, parentId: 'a/', entryIsFolder: false, entry: { row: { ...fileRow('a/y.txt'), size: 1 } } });

        expect(node('a/y.txt')).toBeUndefined();
    });

    it('puts nothing back that an Undo in another bucket restored', () => {
        build('a/x.txt');

        undone('a/y.txt', { connectionId: 'c', rootId: 'elsewhere' });

        expect(node('a/y.txt')).toBeUndefined();
    });

    it('keeps a file whose staged delete is in another bucket', () => {
        build('a/x.txt');

        left('a/x.txt', { connectionId: 'c', rootId: 'elsewhere' }, { staged: true });

        expect(node('a/x.txt')).toBeDefined();
    });

    // RenameService names the old row gone on changes$ before rename.result$ settles; onRenamed
    // then finds nothing to remove and re-lists the folder for the new name.
    it('shows a renamed file under its new name once the old one has gone', fakeAsync(() => {
        build('docs/a.txt', 'docs/b.txt');
        connector.listItems.mockImplementation((_sd: any, id: string) => of({ rows: id === 'docs/'
                ? ['docs/b.txt', 'docs/c.txt'].map(key => ({ ...fileRow(key), extension: 'txt', size: 1 }))
                : [] }));

        changes$.next({ storage: sd, parentId: 'docs/', entryIsFolder: false,
            entry: { row: fileRow('docs/a.txt'), gone: true } });
        expect(node('docs/a.txt'), 'gone on the change').toBeUndefined();

        renamed$.next({ storage: sd, item: fileRow('docs/a.txt'), newId: 'docs/c.txt', complete: true });
        flush();

        expect(node('docs/a.txt')).toBeUndefined();
        expect(node('docs/b.txt')).toBeDefined();
        expect(node('docs/c.txt')).toBeDefined();
    }));

    // The pane is scoped to team/; a pane on the whole bucket stamps its changes with its own,
    // wider scope, and those still name rows here.
    describe('on a pane scoped to a folder', () => {
        const team = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' } as any;

        function buildScoped(...keys: string[]): void {
            component.storageDescriptor = team;
            component.treeRoot = { data: { id: 'team/', name: '' } as any, children: [] };
            component.s3ObjectsTreeNodes = [...explorerService.buildTree(team, component.treeRoot, keys.map(key => ({ bucket: 'b', key, size: 1, lastModified: '2026-01-01T00:00:00Z' })))];
        }

        const scopedNode = (key: string) => explorerService.findNode(key, component.treeRoot, team);

        it('removes a row that another pane on the bucket took away', () => {
            buildScoped('team/a.txt', 'team/b.txt');

            left('team/a.txt', sd);

            expect(scopedNode('team/a.txt')).toBeUndefined();
            expect(scopedNode('team/b.txt')).toBeDefined();
        });

        it('puts back on Undo a row that another pane on the bucket staged away', () => {
            buildScoped('team/a.txt');

            left('team/a.txt', sd, { staged: true });
            expect(scopedNode('team/a.txt'), 'gone while its Undo waits').toBeUndefined();
            undone('team/a.txt');

            expect(scopedNode('team/a.txt')).toBeDefined();
        });

        it('puts nothing back that lies outside its scope', () => {
            buildScoped('team/a.txt');

            undone('other/a.txt');

            expect(component.s3ObjectsTreeNodes.map(n => n.data.id)).toEqual(['team/a.txt']);
        });

        it('removes a row its own pane took away', () => {
            buildScoped('team/a.txt');

            left('team/a.txt', team);

            expect(scopedNode('team/a.txt')).toBeUndefined();
        });

        // a.txt at the bucket root shares its name with team/a.txt, which a lookup by the
        // scope-relative name would find. holds() turns it away, and removeMoved's id check
        // would too: either alone keeps the row.
        it('keeps its rows when what left lies outside its scope', () => {
            buildScoped('team/a.txt');

            left('a.txt', sd);

            expect(scopedNode('team/a.txt')).toBeDefined();
        });
    });

    it('keeps a deleted row that is not loaded off the page that would show it', () => {
        build('logs/a.log');
        const logs = node('logs/')!;
        vi.spyOn(explorerService, 'markRemoved').mockImplementation(() => undefined);

        component.removeItem({ id: 'logs/zz.log', parentId: 'logs/', displayPath: 'logs/zz.log',
            name: 'zz.log', isFolder: false, extension: 'log' });

        expect(explorerService.markRemoved).toHaveBeenCalledWith(logs, 'logs/zz.log');
    });

    it('drops folders a move emptied once the move ends, without the loading mask', fakeAsync(() => {
        build('logs/day/1.log', 'keep.txt');
        rootKeeps();
        const masks: boolean[] = [];
        Object.defineProperty(component, 'showSpinner', { set: v => masks.push(v), get: () => false });

        left('logs/day/1.log');
        tick(10_000);
        expect(node('logs/'), 'a pause is not the end of the move').toBeDefined();
        expect(connector.listItems).not.toHaveBeenCalled();

        removalsEnded('logs/day/');

        expect(node('logs/'), 'at once').toBeUndefined();
        expect(masks).not.toContain(true);
        flush();
    }));

    it('drops the folder above a deleted one when the delete reports what it left', () => {
        build('logs/day/1.log', 'keep.txt');
        rootKeeps();
        changes$.next({ storage: sd, parentId: 'logs/', entryIsFolder: true, deleted: true,
            entry: { row: folderRow('logs/day/'), gone: true } });

        removalsEnded('logs/');

        expect(node('logs/')).toBeUndefined();
        expect(node('keep.txt')).toBeDefined();
    });

    it('lists nothing for removals that left folders of another storage', () => {
        build('logs/day/1.log');
        left('logs/day/1.log');

        foldersLeft$.next({ storage: { connectionId: 'c', rootId: 'other' }, folderIds: ['logs/day/'] });

        expect(connector.listItems).not.toHaveBeenCalled();
    });
});

// The unit specs of ExplorerService stand in for what PrimeNG does to the rows it draws. This one
// draws them with the real TreeTable and a real ExplorerService, so the Load more at the scope
// root goes through the parent links PrimeNG itself sets (null for a top-level row).
describe('S3ExplorerComponent Load more at the root of the rendered tree', () => {
    let fixture: ComponentFixture<S3ExplorerComponent>;

    const file = (name: string): ExplorerItem => ({ id: name, parentId: '', name, displayPath: name, isFolder: false, extension: 'txt', size: 1 });

    function rowIds(): string[] {
        return Array.from(fixture.nativeElement.querySelectorAll('tr[data-row-id]'))
            .map((row: HTMLElement) => row.getAttribute('data-row-id'));
    }

    beforeEach(() => {
        const connector = fakeConnector();
        connector.listItemsPage.mockImplementation((_sd: ConnectionScope, _id: string, opts?: {
            token?: string;
        }) => of(opts?.token ? { rows: [file('b.txt')] } : { rows: [file('a.txt')], nextToken: 'p2' }));
        const state = spyObj<S3StateService>('S3StateService', ['isPathExpanded', 'getAllExpandedPaths', 'saveExpandedPath', 'removeExpandedPath']);
        state.isPathExpanded.mockReturnValue(false);
        state.getAllExpandedPaths.mockReturnValue([]);
        const registry = fakeRegistry(connector);
        TestBed.configureTestingModule({
            imports: [CommonModule, FormsModule, TreeTableModule, CheckboxModule],
            declarations: [S3ExplorerComponent, FileDatePipe, CurrentRowDirective, MockFilesizePipe],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                IMPORT_FROM_DRIVE_PROVIDER,
                { provide: S3StateService, useValue: state },
                { provide: LayoutService, useValue: { isMobile: () => false, isNarrow$: of(false) } },
                { provide: ExplorerService, useValue: new ExplorerService(registry, state) },
                { provide: ActionsService, useValue: mockActionsService() },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort', 'trackFolderExpand', 'trackFolderCollapse']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: ConnectorRegistry, useValue: registry },
                { provide: ExplorerPanesService, useValue: { focusedId: 'p1' } },
                { provide: PANE_ID, useValue: 'p1' },
                ExplorerNavStateService,
            ]
        });
        fixture = TestBed.createComponent(S3ExplorerComponent);
        vi.spyOn(fixture.componentInstance, 'setVirtualScrollItemSize').mockImplementation(() => undefined);
        giveFixtureAHeight(fixture);
        fixture.detectChanges();
        TestBed.inject(ExplorerNavStateService).setStorageDescriptor({ connectionId: 'c1', rootId: 'b' });
        fixture.detectChanges();
    });

    it('shows the next page when the root Load more row is clicked', () => {
        expect(rowIds()).toEqual(['a.txt']);
        const more = fixture.componentInstance.s3ObjectsTreeNodes.find(node => node.data.more);
        // What the fix rests on: PrimeNG drew the row and dropped its link to the root.
        expect(more.parent).toBeNull();

        fixture.nativeElement.querySelector('[data-testid="explorer-load-more"] button.p-button-text').click();
        fixture.detectChanges();

        expect(rowIds()).toEqual(['a.txt', 'b.txt']);
        expect(fixture.nativeElement.querySelector('[data-testid="explorer-load-more"]')).toBeNull();
    });
});
