import type { Mock, MockedObject } from 'vitest';
import { ARCHIVE_READ_ONLY } from '../../common/archive/archive-path';
import { PANE_KEYS } from '../../common/keyboard/pane-keys';
import { ComponentFixture, TestBed, fakeAsync, flush, tick } from '@angular/core/testing';
import { ActivatedRoute, ParamMap, Router, convertToParamMap } from '@angular/router';
import { Location } from '@angular/common';
import { By } from '@angular/platform-browser';
import { ConfirmationService, MessageService } from 'primeng/api';
import { TableModule } from 'primeng/table';
import { AllRowsCheckboxComponent, RowCheckboxComponent } from '../../../common/components/table-checkbox/table-checkbox.component';
import { Splitter, SplitterModule } from 'primeng/splitter';
import { NgxFilesizeModule } from 'ngx-filesize';
import { Component, ElementRef, EventEmitter, Input, NgZone, NO_ERRORS_SCHEMA, Output, ChangeDetectionStrategy } from '@angular/core';
import { BehaviorSubject, EMPTY, NEVER, Subject, of, throwError } from 'rxjs';
import { FileExplorerComponent } from './file-explorer.component';
import { ButtonModule } from 'primeng/button';
import { ExplorerActionsComponent } from '../explorer-actions/explorer-actions.component';
import { FileListComponent } from './file-list/file-list.component';
import { CurrentRowDirective } from '../../common/keyboard/current-row/current-row.directive';
import { ExplorerNavStateService } from '../../service/explorer-nav-state.service';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { Connector } from '../../connectors/connector';
import { FAKE_CAPABILITIES, fakeConnector } from '../../connectors/testing/fake-connector';
import { applyOpaqueNodes } from '../../connectors/testing/opaque-connector';
import { ActionsService } from '../../file-actions/actions.service';
import { S3StateService } from '../../service/s3-state.service';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { ExplorerChange, FoldersLeft } from '../../common/explorer-change';
import { ExplorerToolbarSlotService } from '../../service/explorer-toolbar-slot.service';
import { ExplorerPanesService, PANE_ID } from '../../service/explorer-panes.service';
import { EXPLORER_PANES_TEST_PROVIDER, TOOLBAR_SLOT_TEST_PROVIDER } from '../../service/testing/pane-testing';
import { ToolbarOutletComponent, expectToolbarRunsHandlers, stampToolbar } from '../testing/toolbar-outlet';
import { ExplorerClipboardService } from '../../file-actions/clipboard/explorer-clipboard.service';
import { ClipboardPasteExecutorService } from '../../file-actions/clipboard/clipboard-paste-executor.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { HostGrantDeniedError } from '../../../../service/client-token';
import { NO_CAPABILITIES } from '../../connectors/capabilities';
import { LayoutService } from '../../../../layout/service/app.layout.service';
import { PlacePermission } from '../../common/access-level';
import { SendToDriveService } from '../../file-actions/send-to-drive/send-to-drive.service';
import { ImportFromDriveService } from '../../file-actions/import-from-drive/import-from-drive.service';
import { FeaturesService } from '../../../../service/features.service';
import { FileDropAreaDirective } from '../../../common/directives/file-drop-area/file-drop-area.directive';
import { EXPLORER_DRAG_TYPE } from '../../../common/directives/file-drop-area/explorer-drag-payload';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { CommandAction } from '../../common/keyboard/shortcuts';
import { ActionRow } from '../../common/keyboard/action-target';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { spyObj } from '../../../../../testing/spy-obj';
import type { RenameService } from '../../file-actions/rename/rename.service';
import type { FileCopyMoveService } from '../../file-actions/file-copy-move/file-copy-move.service';
import type { DeleteObjectService } from '../../file-actions/delete-object/delete-object.service';
import type { CreateFolderActionExecutorService } from '../create-folder/create-folder-action-executor.service';
import type { FileUploadActionExecutorService } from '../../file-actions/file-upload/file-upload-action-executor.service';
import type { ShareDialogService } from '../../share/share-dialog.service';
import type { MultiFileDownloadService } from '../../file-actions/file-downloader/multi-file-download.service';
import type { FileDownloaderService } from '../../file-actions/file-downloader/file-downloader.service';

const CONNECTIONS_TEST_PROVIDER = {
    provide: DynamicS3ConnectionService,
    useValue: { getConnections: () => of([{ connectionId: 'c', connectionName: 'Work S3' }]) },
};

const sendToDriveStub = {
    destinations: [] as {
        id: string;
        name: string;
    }[],
    send: vi.fn().mockReturnValue(Promise.resolve()),
};

const importFromDriveStub = {
    import: vi.fn().mockReturnValue(Promise.resolve()),
};

const file = (name: string): ExplorerItem => ({ id: name, parentId: parentOf(name), displayPath: name, name, isFolder: false, extension: 'txt', size: 1, lastModified: 'x' });

/** One row as listItems returns it: an absolute id, a name relative to its folder. */
const item = (key: string): ExplorerItem => {
    const name = key.replace(/\/$/, '').split('/').pop()!;
    return key.endsWith('/')
        ? { id: key, parentId: parentOf(key), displayPath: key, name, isFolder: true, extension: '' }
        : { id: key, parentId: parentOf(key), displayPath: key, name, isFolder: false,
            extension: name.split('.').pop()!, size: 1, lastModified: '2026-01-01T00:00:00Z' };
};

/** listItems' shape: the folder's rows, with no answer for the folder itself. */
const items = (...keys: string[]) => of({ rows: keys.map(item) });

// Pushed by tests that need to simulate the browser moving through history. Reassigned
// per suite so a stale value cannot leak between them.
let queryParams$ = new BehaviorSubject<ParamMap>(convertToParamMap({}));

// The active history entry's state. writePathToUrl records the storage token here
// rather than in the URL, so tests set it to say which storage an entry belongs to.
let historyState: {
    storage?: string;
} | null = null;
const locationStub = { getState: () => historyState };

/**
 * ActivatedRoute stub. The real `queryParamMap` replays the current query params on
 * subscribe, so a deep-linked ?path reaches the component through the stream — seed the
 * subject with it rather than only the snapshot, or the stub tests a router that does
 * not exist. Created per call so each TestBed gets a clean subject.
 */
/**
 * Router stub that behaves like the router: a navigation updates the query params the
 * component observes, and stamps the entry's history state. A bare spy makes the
 * component's own writes look like external navigations, which is the difference
 * between "we moved" and "someone moved us" — the distinction showFolder turns on.
 * Angular suppresses a navigation whose params are shallow-equal, so this does too.
 */
const routerStub = () => ({
    navigate: vi.fn().mockImplementation((_commands: unknown[], extras?: any) => {
        if (extras?.state !== undefined) {
            historyState = extras.state;
        }
        const next = extras?.queryParams?.path ?? null;
        if (next !== (queryParams$.value.get('path') ?? null)) {
            queryParams$.next(convertToParamMap(next === null ? {} : { path: next }));
        }
        return Promise.resolve(true);
    }),
});

const routeStub = (path: string | null = null) => {
    queryParams$ = new BehaviorSubject<ParamMap>(convertToParamMap(path === null ? {} : { path }));
    return {
        snapshot: { queryParamMap: { get: () => path } },
        queryParamMap: queryParams$,
    };
};

// Real, not schema-ignored: rendering the real template is what lets these tests see
// the chip on the identity line and its wiring, rather than an opaque unknown element.
@Component({ selector: 'app-bucket-selector', template: '', changeDetection: ChangeDetectionStrategy.Eager,
 standalone: false })
class BucketSelectorStubComponent {
    @Input()
    compact = false;
    @Input()
    connectionId: string | null = null;
    @Input()
    bucket: any;
    @Output()
    bucketSelect = new EventEmitter<any>();
    switchRootLabel: string | null = null;
    openRootList(): void { }
}

// Stands in for app-explorer-pane's own template, which wraps app-file-explorer with
// its close button through this same slot.
@Component({ selector: 'app-explorer-breadcrumb', template: '', changeDetection: ChangeDetectionStrategy.Eager, standalone: false })
class BreadcrumbStubComponent {
    @Input() segments: unknown;
    @Input() scope: unknown;
    @Input() switchRootLabel: unknown;
    @Input() sharing: unknown;
    @Output() switchRoot = new EventEmitter<unknown>();
    @Output() navigate = new EventEmitter<unknown>();
    @Output() shareFolder = new EventEmitter<{ id: string; method?: 'ai' }>();
}

@Component({ template: '<app-file-explorer><i data-testid="projected"></i></app-file-explorer>', changeDetection: ChangeDetectionStrategy.Eager,
 standalone: false })
class ProjectionHostComponent {
}

/** Comparing is off in these specs: the toolbar's Compare offers nothing. */
const NO_COMPARE = { offer: () => null, openOffer: () => undefined };

describe('FileExplorerComponent', () => {
    let component: FileExplorerComponent;
    let fixture: ComponentFixture<FileExplorerComponent>;
    let nav: ExplorerNavStateService;
    let actions: any;
    let s3: MockedObject<Connector>;
    let messages: MockedObject<MessageService>;
    let state: MockedObject<S3StateService>;
    let uploadResult$: Subject<any>;
    let createFolderResult$: Subject<any>;
    let createFolderOpen$: Subject<any>;
    let copyMoveResult$: Subject<any>;
    let renameResult$: Subject<any>;
    let searchFolder$: Subject<any>;
    let uploadRequest$: Subject<any>;
    let changes$: Subject<ExplorerChange>;
    let foldersLeft$: Subject<FoldersLeft>;
    let folderTree: {
        focusedFolder: Mock;
    };

    beforeEach(async () => {
        uploadResult$ = new Subject<any>();
        createFolderResult$ = new Subject<any>();
        createFolderOpen$ = new Subject<any>();
        copyMoveResult$ = new Subject<any>();
        renameResult$ = new Subject<any>();
        searchFolder$ = new Subject<any>();
        uploadRequest$ = new Subject<any>();
        changes$ = new Subject<ExplorerChange>();
        foldersLeft$ = new Subject<FoldersLeft>();
        actions = {
            compare: NO_COMPARE,
            view: vi.fn(),
            open: vi.fn(),
            downloadFile: spyObj<FileDownloaderService>('FileDownloaderService', ['download']),
            downloadFiles: spyObj<MultiFileDownloadService>('MultiFileDownloadService', ['download']),
            share: spyObj<ShareDialogService>('ShareDialogService', ['open']),
            filesUpload: {
                ...spyObj<FileUploadActionExecutorService>('FileUploadActionExecutorService', ['upload']),
                result$: uploadResult$.asObservable(),
            },
            createFolder: {
                ...spyObj<CreateFolderActionExecutorService>('CreateFolderActionExecutorService', ['openCreateFolderDialog']),
                result$: createFolderResult$.asObservable(),
            },
            openFolder$: createFolderOpen$.asObservable(),
            delete: spyObj<DeleteObjectService>('DeleteObjectService', ['delete']),
            copyMove: {
                ...spyObj<FileCopyMoveService>('FileCopyMoveService', ['copyMove', 'copyMoveChecked']),
                result$: copyMoveResult$.asObservable(),
            },
            rename: {
                ...spyObj<RenameService>('RenameService', ['openDialog']),
                result$: renameResult$.asObservable(),
            },
            changes$: changes$.asObservable(),
            foldersLeft$: foldersLeft$.asObservable(),
            searchFolder$: searchFolder$.asObservable(),
            uploadRequest$: uploadRequest$.asObservable(),
            clipboard: new ExplorerClipboardService(),
            paste: spyObj<ClipboardPasteExecutorService>('ClipboardPasteExecutorService', ['paste']),
            handleItemMenuClick: vi.fn(),
        };
        historyState = null;
        s3 = fakeConnector();
        s3.listItems.mockReturnValue(of({ rows: [] }));
        messages = spyObj<MessageService>('MessageService', ['add']);
        state = spyObj<S3StateService>('S3StateService', ['getCurrentPrefix', 'saveCurrentPrefix']);
        state.getCurrentPrefix.mockReturnValue('');

        await TestBed.configureTestingModule({
            // The real p-button, so a greyed toolbar button is a disabled <button>.
            imports: [ButtonModule],
            declarations: [
                FileExplorerComponent, ExplorerActionsComponent, ToolbarOutletComponent,
                BucketSelectorStubComponent, ProjectionHostComponent, BreadcrumbStubComponent,
            ],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                EXPLORER_PANES_TEST_PROVIDER,
                { provide: PANE_ID, useFactory: (p: ExplorerPanesService) => p.panes[0].id, deps: [ExplorerPanesService] },
                ExplorerNavStateService,
                { provide: ConnectorRegistry, useValue: fakeRegistry(s3) },
                { provide: ActionsService, useValue: actions },
                { provide: MessageService, useValue: messages },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: Router, useValue: routerStub() },
                { provide: ActivatedRoute, useValue: routeStub() },
                { provide: Location, useValue: locationStub },
                { provide: S3StateService, useValue: state },
                { provide: LayoutService, useValue: { isNarrow$: of(false) } },
                { provide: SendToDriveService, useValue: sendToDriveStub },
                { provide: ImportFromDriveService, useValue: importFromDriveStub },
                { provide: FeaturesService, useValue: { isEnabled: () => false } },
                { provide: PANE_KEYS, useValue: true },
                CONNECTIONS_TEST_PROVIDER,
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(FileExplorerComponent);
        component = fixture.componentInstance;
        nav = TestBed.inject(ExplorerNavStateService);
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });
        fixture.detectChanges(); // ngOnInit
        // FolderTreeComponent is not declared here, so the @ViewChild resolves to
        // undefined; the keyboard actions read the focused folder through it. Assigned
        // after the first pass, which is the only one that writes the empty query.
        folderTree = {
            focusedFolder: vi.fn().mockReturnValue(null),
        };
        (component as any).folderTree = folderTree;
    });

    it('says which permission is missing when that is why the folder will not load', () => {
        s3.listItems.mockReturnValue(throwError(() => new HostGrantDeniedError('app.example.com')));
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });
        nav.setPrefix('deep/');
        fixture.detectChanges();

        expect(component.loadError?.detail).toBe('Allow access to app.example.com and try again.');
    });

    // The error text carries the request URL, and that carries the customer's folder names.
    it('keeps the plain sentence for a failure that is not about permission', () => {
        s3.listItems.mockReturnValue(throwError(() => new Error('Http failure response for https://api.example.com/be/api/s3/list?prefix=Invoices/2026/: 502 OK')));
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });
        nav.setPrefix('deep/');
        fixture.detectChanges();

        expect(component.loadError?.title).toBe('Could not load this folder');
        expect(JSON.stringify(component.loadError)).not.toContain('Invoices');
    });

    // The pane says it inline, with Try again; a toast on top was one of four for one failure (T9).
    it('shows a folder that will not load in the pane, not in a toast', () => {
        s3.listItems.mockReturnValue(throwError(() => new TypeError('Failed to fetch')));
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });
        nav.setPrefix('deep/');
        fixture.detectChanges();

        expect(component.loadError?.cause).toBe('network');
        expect(messages.add).not.toHaveBeenCalled();
    });

    // Otherwise the folder we came from stays listed under a breadcrumb naming this one,
    // which reads as being inside it with no way back.
    it('drops the rows of the folder it came from when the next one will not load', () => {
        s3.listItems.mockReturnValue(items('a.zip'));
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });
        fixture.detectChanges();
        expect(component.rows.length).toBe(1);

        s3.listItems.mockReturnValue(throwError(() => new Error('refused')));
        nav.setPrefix('a.zip!/');
        fixture.detectChanges();

        expect(component.rows).toEqual([]);
        expect(component.loadError?.title).toBe('Could not load this folder');
        expect(component.parentFolderId, 'the way back').toBe('');
    });

    it('offers a folder that never listed as no destination, and shows its latest failure', () => {
        s3.listItems.mockReturnValue(throwError(() => new Error('refused')));
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'FULL' });
        nav.setPrefix('deep/');
        fixture.detectChanges();

        expect(component.actionTarget.destination(), 'not a copy target').toBeNull();

        s3.listItems.mockReturnValue(throwError(() => new HostGrantDeniedError('app.example.com')));
        component.refresh();
        fixture.detectChanges();

        expect(component.loadError?.detail).toBe('Allow access to app.example.com and try again.');
    });

    it('keeps the rows on screen when a refresh of that same folder fails', () => {
        s3.listItems.mockReturnValue(items('a.txt'));
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });
        nav.setPrefix('deep/');
        fixture.detectChanges();

        s3.listItems.mockReturnValue(throwError(() => new Error('blip')));
        component.refresh();
        fixture.detectChanges();

        expect(component.rows.length).toBe(1);
        expect(component.loadError).toBeNull();
        // The rows leave no room to say it inline, so this one failure does toast.
        expect(messages.add).toHaveBeenCalledTimes(1);
        // The rows leave no room to say it inline, so this one failure does toast.
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'error', summary: expect.stringContaining('Could not load this folder'),
        }));
    });

    it('offers to edit the connection where that can fix the listing, for whoever may edit it', () => {
        component.loadError = { cause: 'role', title: 'Role', detail: 'Edit it.', inConnection: true };
        component.sd = { connectionId: 'c', rootId: 'b', editableConnection: true } as any;
        expect(component.editConnection).toBeDefined();
        component.sd = { connectionId: 'c', rootId: 'b', editableConnection: false } as any;
        expect(component.editConnection).toBeUndefined();
        component.sd = { connectionId: 'c', rootId: 'b', editableConnection: true } as any;
        component.loadError = { cause: 'busy', title: 'Busy', detail: 'Wait.' };
        expect(component.editConnection).toBeUndefined();
    });

    it('reports a failed refresh of an empty folder in the pane instead of a toast', () => {
        s3.listItems.mockReturnValue(items());
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });
        nav.setPrefix('deep/');
        fixture.detectChanges();

        s3.listItems.mockReturnValue(throwError(() => new Error('blip')));
        component.refresh();
        fixture.detectChanges();

        expect(component.loadError).not.toBeNull();
        expect(messages.add).not.toHaveBeenCalled();
    });

    it('shows the retry loading, not the failure it retries', () => {
        s3.listItems.mockReturnValue(throwError(() => new Error('refused')));
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });
        nav.setPrefix('deep/');
        fixture.detectChanges();
        expect(component.loadError).not.toBeNull();

        s3.listItems.mockReturnValue(NEVER);
        component.refresh();
        fixture.detectChanges();

        expect(component.loading).toBe(true);
        expect(component.loadError).toBeNull();
    });

    it('clears the failure once the folder lists', () => {
        s3.listItems.mockReturnValue(throwError(() => new Error('refused')));
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });
        nav.setPrefix('deep/');
        fixture.detectChanges();
        expect(component.loadError).not.toBeNull();

        s3.listItems.mockReturnValue(items('deep/a.txt'));
        component.refresh();
        fixture.detectChanges();

        expect(component.loadError).toBeNull();
    });

    it('permits nothing while there is no scope', () => {
        nav.setStorageDescriptor(null);

        expect(component.caps).toBe(NO_CAPABILITIES);
    });

    it('holds the current folder ancestor chain', () => {
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });
        nav.setPrefix('a/b/');
        fixture.detectChanges();

        expect(component.currentAncestorIds).toEqual(['', 'a/', 'a/b/']);
    });

    it('survives a null descriptor and still lists once one arrives', () => {
        // ConnectorRegistry.for(null) throws, and a throw in this outer tap
        // kills the listing subscription for good — the rows below never arrive.
        s3.listItems.mockReturnValue(items('a.txt'));
        nav.setStorageDescriptor(null);
        fixture.detectChanges();
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });
        fixture.detectChanges();

        expect(component.rows.length).toBeGreaterThan(0);
    });

    it('tells the toolbar how many rows are selected', () => {
        nav.setSelection([file('a.txt'), file('b.txt')]);
        fixture.detectChanges();

        expect(stampToolbar((component as any).toolbarActionsTemplate).selectionCount).toBe(2);
    });

    // The toolbar is a template the shell stamps elsewhere, so each (output)="handler()" in it
    // is reached only by clicking the stamped button. The e2e suite was the only thing that did.
    it('runs each handler from its toolbar button', () => {
        nav.setSelection([file('a.txt')]);
        // Paste is greyed until something is on the clipboard.
        (component as any).actions.clipboard.set({ connectionId: 'c', rootId: 'b' }, [file('b.txt')], 'copy');
        fixture.detectChanges();
        expectToolbarRunsHandlers(component, (component as any).toolbarActionsTemplate, {
            'create-folder': 'createFolder', paste: 'pasteSelected', refresh: 'refresh',
            search: 'openSearch', open: 'openSelected', download: 'downloadSelected',
            copy: 'copyItems', cut: 'cutItems', rename: 'rename', delete: 'deleteItems',
        }, [expect.objectContaining({ name: 'a.txt' })]);
    });

    describe('import from Drive', () => {

        beforeEach(() => { importFromDriveStub.import.mockClear(); });

        // The picker chooses the source, so the only thing the host decides is where the
        // files land: the folder on screen, as Upload and Paste do.
        it('imports into the folder currently open', () => {
            component.prefix = 'reports/2026/';

            component.importFromDrive();

            expect(importFromDriveStub.import).toHaveBeenCalledWith(expect.objectContaining({ rootId: 'b' }), 'reports/2026/');
        });

        it('imports into the bucket root when no folder is open', () => {
            component.prefix = '';

            component.importFromDrive();

            expect(importFromDriveStub.import).toHaveBeenCalledWith(expect.anything(), '');
        });
    });

    describe('send the selection to Drive', () => {

        beforeEach(() => {
            sendToDriveStub.send.mockClear();
            sendToDriveStub.destinations = [];
        });

        // Re-picking on every send would cost a consent screen each time, which is the
        // whole reason destinations are remembered.
        it('sends to the folder used last', () => {
            sendToDriveStub.destinations = [{ id: 'folder1', name: 'doc' }];
            nav.setSelection([file('a.txt')]);

            component.sendSelectionToDrive();

            expect(sendToDriveStub.send).toHaveBeenCalledWith(expect.objectContaining({ rootId: 'b' }), expect.any(Array), { id: 'folder1', name: 'doc' });
        });

        it('passes no destination when nothing has been granted yet', () => {
            nav.setSelection([file('a.txt')]);

            component.sendSelectionToDrive();

            expect(vi.mocked(sendToDriveStub.send).mock.lastCall[2]).toBeUndefined();
        });

        // Shut by this TestBed's FeaturesService stub, not by the environment: the flag
        // is on in environment.ts, which is what Karma compiles.
        it('does not offer the Drive buttons when the flag is off', () => {
            expect(component.driveAvailable).toBe(false);
            expect(stampToolbar((component as any).toolbarActionsTemplate).driveAvailable).toBe(false);
        });
    });

    // Sorted at the source rather than by seeding the table's `sortField`. Seeding
    // it would make the first Name click flip straight to descending (PrimeNG does
    // `sortField === event.field ? sortOrder * -1 : defaultSortOrder`), while the
    // tree-table — which seeds nothing — goes ascending on its first click. Sorting
    // here keeps the two views' click behaviour identical.
    it('delivers rows folder-first and name-ascending without seeding a sortField', () => {
        s3.listItems.mockReturnValue(items('notes.txt', 'Zebra/', 'apple.txt'));
        component.refresh();

        expect(component.rows.map(r => r.name)).toEqual(['Zebra', 'apple.txt', 'notes.txt']);
    });

    it('renders a ranked listing in the connector order rather than by name', () => {
        s3.listItems.mockReturnValue(of({ rows: [
                { ...item('artifacts/'), rank: 2 },
                { ...item('code/'), rank: 0 },
                { ...item('releases/'), rank: 1 },
            ] }));
        component.refresh();

        expect(component.rows.map(r => r.name)).toEqual(['code', 'releases', 'artifacts']);
    });

    it('re-resolves the folder level on refresh', () => {
        s3.listItems.mockReturnValue(of({ rows: [], folderPermission: 'FULL' }));
        component.refresh();
        expect(component.currentFolderPermission, 'precondition').toBe('FULL');

        s3.listItems.mockReturnValue(of({ rows: [], folderPermission: 'READ' }));
        component.refresh();

        expect(component.currentFolderPermission).toBe('READ');
    });

    // The folder tree passes { foldersOnly: true }; this pane must not, or every file
    // in it disappears.
    it('lists files as well as folders', () => {
        s3.listItems.mockReturnValue(of({ rows: [] }));
        component.refresh();

        expect(vi.mocked(s3.listItems).mock.lastCall[2]).toBeUndefined();
    });

    // listItems drains the pages itself and emits one array, so the multi-page shape
    // this used to stub now lives behind the port (S3Connector collapses there).
    it('renders every row of a drained folder listing', () => {
        s3.listItems.mockReturnValue(items('alpha.txt', 'beta.txt'));
        component.refresh();

        expect(component.rows.map(r => r.name)).toEqual(['alpha.txt', 'beta.txt']);
    });

    it('pushes a history entry for user navigation (replaceUrl: false)', () => {
        const router = TestBed.inject(Router) as any;
        router.navigate.mockClear();
        component.onFolderTreeSelect({ folderId: 'recordings/' });
        // The URL stays clean; the storage token goes into per-entry history state,
        // because ng-ga4 ships the full URL (query string included) to Google on every
        // NavigationEnd and a token there would leak customer bucket names.
        expect(router.navigate).toHaveBeenCalledWith([], expect.objectContaining({
            queryParams: { path: 'recordings/' },
            replaceUrl: false,
            state: { storage: 'c:b' },
        }));
    });

    // A query-param-only navigation reuses the component, so ngOnInit never runs
    // again and the snapshot read cannot see Back/Forward. The URL has to be followed
    // as a stream or the pushed history entries are inert.
    // Two panes cannot share one ?path — pane B's write would come back through
    // pane A's subscription and move it.
    describe('URL writing with several panes', () => {
        let panes: ExplorerPanesService;
        let router: MockedObject<Router>;

        beforeEach(() => {
            panes = TestBed.inject(ExplorerPanesService);
            router = TestBed.inject(Router) as MockedObject<Router>;
            router.navigate.mockClear();
        });

        it('writes the URL while it is the only pane', () => {
            component.onFolderTreeSelect({ folderId: 'a/b' });

            expect(router.navigate).toHaveBeenCalled();
            expect(nav.prefix).toBe('a/b');
        });

        it('stops writing the URL once a second pane exists', () => {
            panes.add();

            component.onFolderTreeSelect({ folderId: 'a/b' });

            expect(router.navigate).not.toHaveBeenCalled();
            // The view still moves — only the URL is left alone.
            expect(nav.prefix).toBe('a/b');
        });

        // Navigating at N = 1 first is what makes lastUrlPath non-null; without it the
        // comparison short-circuits and the gate is never reached.
        it('ignores an inbound ?path once a second pane exists', () => {
            component.onFolderTreeSelect({ folderId: 'start' });
            expect(nav.prefix).toBe('start');
            panes.add();
            state.saveCurrentPrefix.mockClear();

            queryParams$.next(convertToParamMap({ path: 'somewhere/else' }));

            expect(nav.prefix).toBe('start');
            expect(state.saveCurrentPrefix).not.toHaveBeenCalledWith(expect.anything(), '');
        });

        it('writes the URL again after closing back to one pane', () => {
            panes.add();
            panes.remove(panes.panes[1].id);

            component.onFolderTreeSelect({ folderId: 'a/b' });

            expect(router.navigate).toHaveBeenCalled();
        });
    });

    describe('browser history', () => {
        it('follows a Back/Forward change to the path query param', () => {
            component.onFolderTreeSelect({ folderId: 'recordings/2026-05/' });
            expect(nav.prefix).toBe('recordings/2026-05/');

            // Back: the router rewrites the query params; the component is not rebuilt.
            historyState = { storage: 'c:b' };
            queryParams$.next(convertToParamMap({ path: 'recordings' }));

            expect(nav.prefix).toBe('recordings/');
        });

        it('follows a Back that clears the param entirely', () => {
            component.onFolderTreeSelect({ folderId: 'recordings/' });
            historyState = { storage: 'c:b' };
            queryParams$.next(convertToParamMap({}));

            expect(nav.prefix).toBe('');
        });

        // Following history must not write the URL again: that would push a fresh entry
        // for a move the user made with the Back button, and the two would fight.
        it('does not write the URL back when following history', () => {
            const router = TestBed.inject(Router) as any;
            component.onFolderTreeSelect({ folderId: 'recordings/2026-05/' });
            router.navigate.mockClear();

            historyState = { storage: 'c:b' };
            queryParams$.next(convertToParamMap({ path: 'recordings' }));

            expect(router.navigate).not.toHaveBeenCalled();
        });

        // A history entry has to say which bucket it belongs to. Switching buckets only
        // *replaces* the newest entry, so older ones from the previous bucket stay in
        // history — and pressing Back would otherwise apply that bucket's folder to the
        // current one, and persist it as the current bucket's saved location.
        it('ignores a history entry belonging to another bucket', () => {
            component.onFolderTreeSelect({ folderId: 'reports/' });
            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'other-bucket' });
            const prefixAfterSwitch = nav.prefix;
            state.saveCurrentPrefix.mockClear();

            // Back onto an entry written while the first bucket was open.
            historyState = { storage: 'c:b' };
            queryParams$.next(convertToParamMap({ path: 'reports' }));

            expect(nav.prefix).toBe(prefixAfterSwitch);
            expect(state.saveCurrentPrefix).not.toHaveBeenCalled();
        });

        // Bucket name alone is not an identity: two connections can expose the same one.
        // BucketSelectorComponent reads :connectionId from a snapshot exactly once, so
        // Back across connections leaves the descriptor on the newer connection while
        // the URL claims the older — and a name-only guard would let that path through.
        it('ignores a history entry belonging to another connection with the same bucket name', () => {
            component.onFolderTreeSelect({ folderId: 'reports/' });
            nav.setStorageDescriptor({ connectionId: 'c2', rootId: 'b' });
            const prefixAfterSwitch = nav.prefix;
            state.saveCurrentPrefix.mockClear();

            // Back onto connection 'c' — same bucket name, different connection.
            historyState = { storage: 'c:b' };
            queryParams$.next(convertToParamMap({ path: 'reports' }));

            expect(nav.prefix).toBe(prefixAfterSwitch);
            expect(state.saveCurrentPrefix).not.toHaveBeenCalled();
        });

        it('applies a history entry belonging to the current storage', () => {
            component.onFolderTreeSelect({ folderId: 'reports/2026/' });

            historyState = { storage: 'c:b' };
            queryParams$.next(convertToParamMap({ path: 'reports' }));

            expect(nav.prefix).toBe('reports/');
        });

        // A link someone typed by hand carries no token; it behaved this way before the
        // token existed and must keep doing so.
        it('still follows an entry that carries no storage token', () => {
            component.onFolderTreeSelect({ folderId: 'reports/2026/' });

            queryParams$.next(convertToParamMap({ path: 'reports' }));

            expect(nav.prefix).toBe('reports/');
        });

        // Back pressed while the connection/bucket is still resolving. There is nothing
        // to list against yet, so nothing happens — but the navigation must not be lost:
        // pairing the URL with the descriptor re-delivers it the moment storage lands.
        it('applies a history change made before the storage resolved, once it resolves', () => {
            nav.setStorageDescriptor(null);
            historyState = { storage: 'c:b2' };
            queryParams$.next(convertToParamMap({ path: 'reports' }));
            expect(nav.prefix).toBe('');

            state.getCurrentPrefix.mockReturnValue('saved/folder');
            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b2' });

            // The held path wins over the saved prefix, and is still token-checked.
            // It arrives in the older slash-free spelling and is read as an id.
            expect(nav.prefix).toBe('reports/');
        });

        // Changing connection navigates without preserving ?path. That clearing must not
        // be read as intent to open the root, or it would replace the incoming bucket's
        // saved folder — breaking "returning to a bucket re-opens its last folder".
        it('restores the saved folder when a connection change clears the query', () => {
            nav.setStorageDescriptor(null);
            historyState = null; // no token: not our entry
            queryParams$.next(convertToParamMap({}));

            state.getCurrentPrefix.mockReturnValue('saved/folder');
            nav.setStorageDescriptor({ connectionId: 'c2', rootId: 'b2' });

            expect(nav.prefix).toBe('saved/folder/');
        });

        // A Back during startup, then a connection change before the bucket lands. The
        // later navigation is the current one; the earlier path refers to storage being
        // left and must not surface under the incoming bucket.
        it('prefers the latest navigation when several arrive before storage', () => {
            nav.setStorageDescriptor(null);
            historyState = { storage: 'c:b' };
            queryParams$.next(convertToParamMap({ path: 'reports' })); // Back, held

            historyState = null; // connection change
            queryParams$.next(convertToParamMap({}));

            state.getCurrentPrefix.mockReturnValue('saved/folder');
            nav.setStorageDescriptor({ connectionId: 'c2', rootId: 'b2' });

            expect(nav.prefix).toBe('saved/folder/');
        });

        // The bucket root is written as the ABSENCE of ?path, so an empty path is not
        // the same as "the URL says nothing" — when the entry carries our token it is a
        // deliberate navigation to the root and must beat the saved folder. Reachable by
        // pressing Back to a root entry during startup: applyPrefix never ran, so the
        // saved prefix is still the folder the user came from.
        it('honours a tokened root entry over the saved folder', () => {
            nav.setStorageDescriptor(null);
            historyState = { storage: 'c:b2' };
            // Into a folder, then Back to the root — the URL has to actually move, or
            // this is indistinguishable from a cold start that was always at the root.
            queryParams$.next(convertToParamMap({ path: 'docs' }));
            queryParams$.next(convertToParamMap({}));

            state.getCurrentPrefix.mockReturnValue('saved/folder');
            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b2' });

            expect(nav.prefix).toBe('');
        });

        it('ignores a pre-storage path whose entry belongs to other storage', () => {
            nav.setStorageDescriptor(null);
            historyState = { storage: 'c:somewhere-else' };
            queryParams$.next(convertToParamMap({ path: 'reports' }));

            state.getCurrentPrefix.mockReturnValue('saved/folder');
            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b2' });

            expect(nav.prefix).toBe('saved/folder/');
        });

        // The component writes the URL itself, so every navigation echoes back through
        // this stream. Without a guard that echo re-enters the handler. The echoed
        // param is deliberately in the older spelling: the guard has to compare the
        // COERCED value, or a legacy URL never looks like the folder already on screen.
        it('ignores the echo of its own URL write', () => {
            component.onFolderTreeSelect({ folderId: 'recordings/' });
            state.saveCurrentPrefix.mockClear();

            historyState = { storage: 'c:b' };
            queryParams$.next(convertToParamMap({ path: 'recordings' }));

            expect(state.saveCurrentPrefix).not.toHaveBeenCalled();
        });
    });

    it('replaces (does not push) history on the initial restore', () => {
        // beforeEach: getCurrentPrefix() returns '' → restore navigates with replaceUrl: true.
        const router = TestBed.inject(Router) as any;
        expect(router.navigate).toHaveBeenCalledWith([], expect.objectContaining({ replaceUrl: true }));
    });

    it('navigates to a folder by its id, not by joining its name', () => {
        component.onOpenFolder({ id: 'recordings/2026/', parentId: 'recordings/', name: '2026',
            displayPath: 'recordings/2026/', isFolder: true, extension: '' });

        expect(nav.prefix).toBe('recordings/2026/');
    });

    it('navigates to the opaque parent id supplied by the file list', () => {
        component.onOpenParent('parent-opaque-id');

        expect(nav.prefix).toBe('parent-opaque-id');
    });

    describe('the folder the file list offers as the parent', () => {

        it('is the chain entry below the folder on screen', () => {
            component.prefix = 'a/b/';
            component.currentAncestorIds = ['', 'a/', 'a/b/'];

            expect(component.parentFolderId).toBe('a/');
        });

        it('is the scope root from one level below it, including a bucket root', () => {
            component.prefix = 'docs/';
            component.currentAncestorIds = ['', 'docs/'];

            expect(component.parentFolderId).toBe('');
        });

        it('is absent at a scope root, whose chain is one long', () => {
            component.prefix = 'team/docs/';
            component.currentAncestorIds = ['team/docs/'];

            expect(component.parentFolderId).toBeNull();
        });

        // A chain a connector resolves asynchronously can still describe the folder
        // just left, which would leave `...` pointing into the wrong branch.
        it('is absent while the chain still ends at the folder just left', () => {
            component.prefix = 'new-folder/';
            component.currentAncestorIds = ['', 'old-folder/'];

            expect(component.parentFolderId).toBeNull();
        });
    });

    // Two folders with the same name in one parent resolve to one prefix under
    // name-based navigation. Ids keep them apart.
    it('navigates to the id it was given even when a sibling shares the name', () => {
        component.onOpenFolder({ id: 'a/Reports-2/', parentId: 'a/', name: 'Reports',
            displayPath: 'a/Reports-2/', isFolder: true, extension: '' });

        expect(nav.prefix).toBe('a/Reports-2/');
    });

    it('lists the folder id it was given, without re-prefixing it', () => {
        component.onOpenFolder({ id: 'docs/', parentId: '', name: 'docs',
            displayPath: 'docs/', isFolder: true, extension: '' });

        expect(vi.mocked(s3.listItems).mock.lastCall[1]).toBe('docs/');
    });

    it('views the file when opening a single selected file', () => {
        nav.setSelection([file('a.txt')]);
        component.openSelected();
        expect(actions.open).toHaveBeenCalledWith(expect.anything(), file('a.txt'), expect.anything());
    });

    // The dialogs gate on the object's own level, and the row is what carries it, so it is
    // the row, not a copy of some of its fields, that is handed on.
    it('hands the row itself, with its permission, to the view action', () => {
        const row = { ...file('a.txt'), permission: 'READ' as const };
        component.onOpenFile(row);
        expect(vi.mocked(actions.open).mock.lastCall[1]).toBe(row);
    });

    // The list sorts this same array in place, so the viewer's Next follows the screen.
    it('hands the listing on screen to the view action', () => {
        component.rows = [file('b.txt'), file('a.txt')];
        component.onOpenFile(component.rows[1]);
        expect(vi.mocked(actions.open).mock.lastCall[2]).toBe(component.rows);
    });

    it('navigates into a file the connector opens as a folder, instead of viewing it', () => {
        s3.openAsFolder.mockReturnValue('a.zip!/');

        component.onOpenFile(file('a.zip'));

        expect(nav.prefix).toBe('a.zip!/');
        expect(actions.open).not.toHaveBeenCalled();
    });

    it('hands the selection to the Share dialog, folders included', () => {
        const folder = { id: 'd/', parentId: parentOf('d/'), displayPath: 'd/', name: 'd', isFolder: true, extension: '' };
        nav.setSelection([file('a.txt'), folder]);
        component.shareSelected();
        expect(actions.share.open).toHaveBeenCalledWith(expect.anything(), [
            expect.objectContaining({ id: 'a.txt' }), expect.objectContaining({ id: 'd/' })
        ]);
    });

    it('shares a breadcrumb folder through the Share dialog, the bucket root as the bucket', () => {
        fixture.detectChanges();
        const breadcrumb = fixture.debugElement.query(By.directive(BreadcrumbStubComponent)).componentInstance as BreadcrumbStubComponent;
        breadcrumb.shareFolder.emit({ id: '', method: 'ai' });
        expect(actions.share.open).toHaveBeenCalledWith(expect.anything(),
            [expect.objectContaining({ id: '', name: 'b', isFolder: true })], { method: 'ai' });
        breadcrumb.shareFolder.emit({ id: 'd/e/' });
        expect(actions.share.open).toHaveBeenLastCalledWith(expect.anything(),
            [expect.objectContaining({ id: 'd/e/', name: 'e', isFolder: true })], {});
    });

    it('gives the breadcrumb the item menu\'s Share… gate for a folder: only its owner may share one', () => {
        vi.spyOn(component['server'], 'state').mockReturnValue('shown');
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', canManageAccess: false });
        fixture.detectChanges();
        expect(component.breadcrumbSharing?.share).toBe(false);
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', canManageAccess: true });
        fixture.detectChanges();
        expect(component.breadcrumbSharing?.share).toBe(true);
        expect(fixture.debugElement.query(By.directive(BreadcrumbStubComponent)).componentInstance.sharing)
            .toBe(component.breadcrumbSharing);
    });

    describe('toolbar actions', () => {

        // The tree-table targets selectedNodes[0], which is ambiguous when the
        // selection is empty or spans folders. This view has an explicit current
        // location, so that is the unambiguous target.
        it('creates a folder in the current folder, not in the selection', () => {
            nav.setPrefix('a/b/');
            component.selection = [{ id: 'a/b/other/', parentId: parentOf('a/b/other/'), displayPath: 'a/b/other/', name: 'other', isFolder: true, extension: '' }];

            component.createFolder();

            expect(actions.createFolder.openCreateFolderDialog)
                .toHaveBeenCalledWith(expect.objectContaining({ key: 'a/b/' }));
        });

        it('opens the folder the create dialog found already there', () => {
            nav.setPrefix('a/');

            createFolderOpen$.next({ storageDescriptor: { connectionId: 'c', rootId: 'b' }, folderId: 'a/reports/' });

            expect(nav.prefix).toBe('a/reports/');
        });

        it('ignores an open meant for another storage', () => {
            nav.setPrefix('a/');

            createFolderOpen$.next({ storageDescriptor: { connectionId: 'other', rootId: 'b' }, folderId: 'a/reports/' });

            expect(nav.prefix).toBe('a/');
        });

        it('creates a folder in the bucket root at the top level', () => {
            nav.setPrefix('');
            component.createFolder();
            expect(actions.createFolder.openCreateFolderDialog)
                .toHaveBeenCalledWith(expect.objectContaining({ key: '' }));
        });

        it('uploads into the current folder', () => {
            nav.setPrefix('a/b/');
            component.uploadFiles([{ relativePath: '', file: new File([''], 'x.txt') } as any]);
            expect(actions.filesUpload.upload)
                .toHaveBeenCalledWith(expect.objectContaining({ keyPrefix: 'a/b/' }));
        });

        it('deletes the current selection', () => {
            const selection = [file('notes.txt')];
            nav.setSelection(selection);

            component.deleteItems(component.selection);

            expect(actions.delete.delete)
                .toHaveBeenCalledWith(expect.objectContaining({ items: selection }));
        });

        it('warns instead of deleting when nothing is selected', () => {
            nav.setSelection([]);
            component.deleteItems(component.selection);
            expect(actions.delete.delete).not.toHaveBeenCalled();
            expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn' }));
        });

        it('copies the current selection onto the clipboard', () => {
            const selection = [file('notes.txt')];
            nav.setSelection(selection);

            component.copyItems(component.selection);

            const clipboard = actions.clipboard;
            expect(clipboard.contents?.action).toBe('copy');
            expect(clipboard.contents?.items).toEqual(selection);
        });

        it('cuts the current selection onto the clipboard', () => {
            const selection = [file('notes.txt')];
            nav.setSelection(selection);

            component.cutItems(component.selection);

            const clipboard = actions.clipboard;
            expect(clipboard.contents?.action).toBe('move');
            expect(clipboard.contents?.items).toEqual(selection);
        });

        it('warns instead of copying when nothing is selected', () => {
            nav.setSelection([]);
            component.copyItems(component.selection);
            const clipboard = actions.clipboard;
            expect(clipboard.contents).toBeNull();
            expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn' }));
        });

        it('warns instead of cutting when nothing is selected', () => {
            nav.setSelection([]);
            component.cutItems(component.selection);
            const clipboard = actions.clipboard;
            expect(clipboard.contents).toBeNull();
            expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn' }));
        });

        it('pastes into the folder currently on screen', () => {
            nav.setPrefix('a/b/');

            component.pasteSelected();

            const pasteExecutor = actions.paste as MockedObject<ClipboardPasteExecutorService>;
            expect(pasteExecutor.paste).toHaveBeenCalledWith({
                storageDescriptor: { connectionId: 'c', rootId: 'b' },
                prefix: 'a/b/',
            });
        });

        // The prefix reaches the executor ABSOLUTE: `prefix` is already the folder id,
        // and nothing on the way re-absolutises it.
        it('sends the absolute prefix on a scoped connection', () => {
            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', rootPrefix: 'scope/' });
            nav.setPrefix('scope/docs/');

            component.pasteSelected();

            const pasteExecutor = actions.paste as MockedObject<ClipboardPasteExecutorService>;
            expect(vi.mocked(pasteExecutor.paste).mock.lastCall[0].prefix).toBe('scope/docs/');
        });

        // The bucket selector emits a bucketless descriptor while the listing loads,
        // and never resolves it while the host-grant affordance is up.
        it('does nothing until a bucket is known', () => {
            nav.setStorageDescriptor({ connectionId: 'c', rootId: '' });
            nav.setSelection([file('notes.txt')]);

            component.copyItems(component.selection);
            component.pasteSelected();

            expect(actions.clipboard.contents).toBeNull();
            expect((actions.paste as MockedObject<ClipboardPasteExecutorService>).paste)
                .not.toHaveBeenCalled();
        });
    });

    // The item menu's Upload is a folder capability, and folder rows render in
    // this view too — it must actually do something here.
    it('opens the upload dialog when the item menu requests an upload', () => {
        uploadRequest$.next({ storageDescriptor: { connectionId: 'c', rootId: 'b' }, prefix: 'docs/' });
        expect(component.uploadTargetPrefix).toBe('docs/');
        expect(component.emptyFolderUploadDialogVisible).toBe(true);
    });

    it('ignores an upload request for another bucket', () => {
        uploadRequest$.next({
            storageDescriptor: { connectionId: 'c', rootId: 'other-bucket' },
            prefix: 'docs/',
        });

        expect(component.emptyFolderUploadDialogVisible).toBe(false);
    });

    it('ignores an upload request for another connection', () => {
        uploadRequest$.next({
            storageDescriptor: { connectionId: 'c2', rootId: 'b' },
            prefix: 'docs/',
        });

        expect(component.emptyFolderUploadDialogVisible).toBe(false);
    });

    it('uploads into the folder the item menu targeted, not the current one', () => {
        nav.setPrefix('elsewhere/');
        uploadRequest$.next({ storageDescriptor: { connectionId: 'c', rootId: 'b' }, prefix: 'docs/' });

        component.uploadFilesFromDialog([{ relativePath: '', file: new File([''], 'x.txt') } as any]);

        expect(actions.filesUpload.upload).toHaveBeenCalledWith(expect.objectContaining({ keyPrefix: 'docs/' }));
    });

    it('uploads a drop still being read to the storage it was dropped on, not the one shown by then', async () => {
        nav.setStorageDescriptor({ connectionId: 'a', rootId: 'bucket-a' });
        let read!: (files: any[]) => void;
        component.onUploadDrop({ files: new Promise(resolve => read = resolve), targetKey: 'photos/' });

        nav.setStorageDescriptor({ connectionId: 'b', rootId: 'bucket-b' });
        read([{ relativePath: 'dir/x.txt', file: new File([''], 'x.txt') }]);
        await Promise.resolve();

        expect(actions.filesUpload.upload).toHaveBeenCalledWith(expect.objectContaining({
            storageDescriptor: expect.objectContaining({ connectionId: 'a', rootId: 'bucket-a' }),
            keyPrefix: 'photos/',
        }));
    });

    // The pane keeps a bucketless scope when the bucket list fails to load, and its list still takes drops.
    it('ignores files or items dropped before a bucket is known', async () => {
        nav.setStorageDescriptor({ connectionId: 'c', rootId: '' });

        component.onUploadDrop({ files: Promise.resolve([{ relativePath: '', file: new File([''], 'x.txt') } as any]), targetKey: '' });
        await component.onCopyMoveDrop({
            drop: { handle: { sourceItem: file('a.txt'), action: 'copy' }, source: { connectionId: 'o', rootId: 'b' } },
            targetKey: '',
        });

        expect(actions.filesUpload.upload).not.toHaveBeenCalled();
        expect(actions.copyMove.copyMoveChecked).not.toHaveBeenCalled();
    });

    it('transfers out of the storage the drag came from', () => {
        const source = { connectionId: 'other-conn', rootId: 'other-bucket' };

        void component.onCopyMoveDrop({
            drop: { handle: { sourceItem: file('a.txt'), action: 'copy' }, source },
            targetKey: 'docs/',
        });

        const [descriptor] = vi.mocked(actions.copyMove.copyMoveChecked).mock.lastCall[0];
        expect(descriptor.sourceStorageDescriptor).toBe(source);
        expect(descriptor.destinationStorageDescriptor).toEqual({ connectionId: 'c', rootId: 'b' });
        expect(descriptor.destinationPrefix).toBe('docs/');
    });

    // The destination connector caches a client per batch id; a drop that never frees
    // it strands one client per dragged item for the rest of the session.
    it('releases the batch it created, but not before the transfer finishes', async () => {
        const source = { connectionId: 'other-conn', rootId: 'other-bucket' };
        // Settled by hand: a spy that answers immediately cannot tell an awaited
        // transfer from an unawaited one, and releasing early frees a client mid-upload.
        let finish: () => void;
        actions.copyMove.copyMoveChecked.mockReturnValue(new Promise<boolean[]>(r => finish = () => r([true])));

        const drop = component.onCopyMoveDrop({
            drop: { handle: { sourceItem: file('a.txt'), action: 'copy' }, source },
            targetKey: 'docs/',
        });
        await Promise.resolve();
        expect(s3.releaseBatch).not.toHaveBeenCalled();

        finish();
        await drop;

        const batchId = vi.mocked(actions.copyMove.copyMoveChecked).mock.lastCall[0][0].batchId;
        expect(s3.releaseBatch).toHaveBeenCalledTimes(1);
        expect(s3.releaseBatch).toHaveBeenCalledWith(batchId);
    });

    // Rows carry absolute ids and navigation state stays relative, so only a scoped
    // connection can tell the two apart.
    describe('scoped connection', () => {
        const scoped = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' };

        // Scoped fixtures, not the unscoped `file()`: on an unscoped item the id and
        // the key are the same string, so these tests could not tell the two apart.
        const scopedFile = (relative: string): ExplorerItem => ({
            id: 'team/docs/' + relative, parentId: parentOf('team/docs/' + relative),
            displayPath: relative,
            name: relative.split('/').pop()!, isFolder: false, extension: 'txt',
            size: 1, lastModified: 'x',
        });

        beforeEach(() => {
            nav.setStorageDescriptor(scoped);
        });

        // Both routes now supply an absolute prefix, so neither may be absolutised
        // again. Nothing else pins that: a second conversion would leave every
        // unscoped test green and double the scope root here.
        it('uploads from the item menu to the prefix it was handed', () => {
            uploadRequest$.next({ storageDescriptor: scoped, prefix: 'team/docs/reports/' });

            component.uploadFilesFromDialog([{ relativePath: '', file: new File([''], 'x.txt') } as any]);

            expect(actions.filesUpload.upload).toHaveBeenCalledWith(expect.objectContaining({ keyPrefix: 'team/docs/reports/' }));
        });

        it('uploads from the toolbar to the folder id on screen, unconverted', () => {
            nav.setPrefix('team/docs/reports/');

            component.uploadFiles([{ relativePath: '', file: new File([''], 'x.txt') } as any]);

            expect(actions.filesUpload.upload).toHaveBeenCalledWith(expect.objectContaining({ keyPrefix: 'team/docs/reports/' }));
        });

        it('opens a file with the absolute key', () => {
            component.onOpenFile(scopedFile('a/notes.txt'));
            expect(actions.open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'team/docs/a/notes.txt' }), expect.anything());
        });

        it('downloads the selection with the absolute key, through the path the item menu takes', () => {
            nav.setSelection([scopedFile('a/notes.txt')]);
            component.downloadSelected();
            expect(actions.downloadFiles.download).toHaveBeenCalledWith(expect.anything(), [expect.objectContaining({ id: 'team/docs/a/notes.txt' })]);
        });

        it('shares the selection with absolute keys', () => {
            nav.setSelection([scopedFile('a/one.txt'), scopedFile('a/two.txt')]);
            component.shareSelected();
            expect(actions.share.open).toHaveBeenCalledWith(expect.anything(), [
                expect.objectContaining({ id: 'team/docs/a/one.txt' }), expect.objectContaining({ id: 'team/docs/a/two.txt' })
            ]);
        });
    });

    describe('freshness after a mutation', () => {
        const bucket = { connectionId: 'c', rootId: 'b' };
        /** The removals out of `bucket` have ended, leaving these folders. */
        const removalsEnded = (...folderIds: string[]) => foldersLeft$.next({ storage: bucket, folderIds });

        it('re-lists the folder on screen when the connector says it changed outside the app, and watches that folder alone', fakeAsync(() => {
            const watches: { folder: string; changed: Subject<void> }[] = [];
            s3.watchFolder = vi.fn((_scope: unknown, folder: string) => {
                const changed = new Subject<void>();
                watches.push({ folder, changed });
                return changed;
            });
            nav.setPrefix('a/b/');
            expect(watches.map(watch => watch.folder)).toEqual(['a/b/']);
            s3.listItems.mockClear();

            watches[0].changed.next();
            tick(300); // RELOAD_THROTTLE_MS
            expect(s3.listItems).toHaveBeenCalled();

            nav.setPrefix('a/');
            expect(watches.map(watch => watch.folder)).toEqual(['a/b/', 'a/']);
            expect(watches[0].changed.observed, 'the folder left is no longer watched').toBe(false);
            delete s3.watchFolder;
            flush();
        }));

        it('reloads the folder when an upload lands in it', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false });

            expect(s3.listItems).toHaveBeenCalled();
        });

        it('ignores an upload from another connection', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: { connectionId: 'c2', rootId: 'b' }, parentId: 'a/b/', entryIsFolder: false });

            expect(s3.listItems).not.toHaveBeenCalled();
        });

        it('ignores a create-folder from another connection', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: { connectionId: 'c2', rootId: 'b' }, parentId: 'a/b/', entryIsFolder: true });

            expect(s3.listItems).not.toHaveBeenCalled();
        });

        // The other half of the storage identity: one connection exposes many buckets,
        // and only the connection id was ever varied above.
        it('ignores a delete from another bucket on the same connection', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: { connectionId: 'c', rootId: 'b2' }, parentId: 'a/b/', entryIsFolder: false });

            expect(s3.listItems).not.toHaveBeenCalled();
        });

        it('ignores a mutation in an unrelated folder', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'other/', entryIsFolder: false });

            expect(s3.listItems).not.toHaveBeenCalled();
        });

        // A change below this folder may have created the subfolder it landed in,
        // which this listing must then show.
        it('reloads for a mutation in a subfolder', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'a/b/deeper/', entryIsFolder: false });

            expect(s3.listItems).toHaveBeenCalled();
        });

        it('reloads when a folder is moved out of the current folder', () => {
            nav.setPrefix('');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: '', entryIsFolder: true });

            expect(s3.listItems).toHaveBeenCalled();
        });

        // A row the delete removed must leave the selection with it: PrimeNG appends
        // the next checkbox click to whatever it still holds, so a survivor there is
        // invisible but live, and every toolbar action keeps acting on it.
        it('drops a deleted row from the selection', () => {
            s3.listItems.mockReturnValue(items('x.txt', 'y.txt'));
            nav.setPrefix('');
            nav.setSelection([file('x.txt'), file('y.txt')]);
            s3.listItems.mockReturnValue(items('y.txt'));

            changes$.next({ storage: bucket, parentId: '', entryIsFolder: false });

            expect(nav.selection.map(i => i.id)).toEqual(['y.txt']);
        });

        // A re-list is the moment a narrowed grant becomes visible. Pruning kept the OLD
        // row objects filtered by id, so the pre-refresh level survived and Delete stayed
        // enabled on a row the server had just made read-only.
        it('re-reads the kept rows off the new listing', () => {
            s3.listItems.mockReturnValue(of({ rows: [{ ...item('x.txt'), permission: 'FULL' }] }));
            nav.setPrefix('');
            nav.setSelection([{ ...item('x.txt'), permission: 'FULL' }]);
            expect(component.canDeleteSelection, 'precondition').toBe(true);
            s3.listItems.mockReturnValue(of({ rows: [{ ...item('x.txt'), permission: 'READ' }] }));

            changes$.next({ storage: bucket, parentId: '', entryIsFolder: false });

            expect(nav.selection.map(i => i.permission)).toEqual(['READ']);
            expect(component.canDeleteSelection).toBe(false);
        });

        it('reloads after a new folder is created here', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: true });

            expect(s3.listItems).toHaveBeenCalled();
        });

        it('reloads after a delete here', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false });

            expect(s3.listItems).toHaveBeenCalled();
        });

        // A move publishes both ends; either landing here should refresh.
        it('reloads when a move leaves this folder', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'target/', entryIsFolder: false });
            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false });

            expect(s3.listItems).toHaveBeenCalled();
        });

        it('reloads when a move arrives in this folder', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false });
            changes$.next({ storage: bucket, parentId: 'other/', entryIsFolder: false });

            expect(s3.listItems).toHaveBeenCalled();
        });

        const elsewhere = { connectionId: 'other', rootId: 'elsewhere' };

        it('ignores a copy/move whose ends are both in another bucket', () => {
            s3.listItems.mockClear();

            changes$.next({ storage: elsewhere, parentId: 'b/', entryIsFolder: false });
            changes$.next({ storage: elsewhere, parentId: 'a/', entryIsFolder: false });

            expect(s3.listItems).not.toHaveBeenCalled();
        });

        it('refreshes for the destination end when only that end is on screen', () => {
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: '', entryIsFolder: false });
            changes$.next({ storage: elsewhere, parentId: 'a/', entryIsFolder: false });

            expect(s3.listItems).toHaveBeenCalled();
        });

        // A copy publishes no source-side change at all now, so what is left to pin
        // here is the view's own gate: the very folder on screen, in another storage.
        it('ignores a change in this folder that happened in another storage', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: elsewhere, parentId: 'a/b/', entryIsFolder: false });

            expect(s3.listItems).not.toHaveBeenCalled();
        });

        it('refreshes when an ancestor of the current folder is deleted', () => {
            nav.setPrefix('a/b/c/');
            s3.listItems.mockClear();

            // Deleting 'a/b/' names its parent 'a/', which lies ABOVE the folder on
            // screen — no chain resolved from 'a/' can contain this prefix.
            changes$.next({ storage: bucket, parentId: 'a/', entryIsFolder: true });

            expect(s3.listItems).toHaveBeenCalled();
        });

        it('does not re-list for a folder described as appearing above this one', () => {
            nav.setPrefix('a/b/photos/');
            s3.listItems.mockClear();
            const entry = { row: {
                    id: 'a/b/photos/', parentId: 'a/b/', name: 'photos', displayPath: 'a/b/photos/',
                    isFolder: true, extension: '',
                } };

            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: true, entry });

            expect(s3.listItems).not.toHaveBeenCalled();
        });

        it('takes a file that landed below as the subfolder it implies, without a listing', () => {
            s3.listItems.mockReturnValue(items('x.txt'));
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();
            const entry = { row: {
                    id: 'a/b/photos/2024/p.jpg', parentId: 'a/b/photos/2024/', name: 'p.jpg',
                    displayPath: 'a/b/photos/2024/p.jpg', isFolder: false, extension: 'jpg',
                } };

            changes$.next({ storage: bucket, parentId: 'a/b/photos/2024/', entryIsFolder: false, entry });

            expect(s3.listItems).not.toHaveBeenCalled();
            expect(component.rows.map(r => r.id)).toContain('a/b/photos/');
        });

        // Only a listing can say whether the subfolder emptied, and none can before the last
        // object leaves.
        it('re-lists for something gone below this folder when the removals end', fakeAsync(() => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();
            const entry = { row: { ...item('a/b/deeper/x.txt'), parentId: 'a/b/deeper/' }, gone: true as const };

            changes$.next({ storage: bucket, parentId: 'a/b/deeper/', entryIsFolder: false, entry });
            tick(5000);
            expect(s3.listItems, 'a pause is not the end of the removals').not.toHaveBeenCalled();

            removalsEnded('a/b/deeper/');
            expect(s3.listItems, 'at once').toHaveBeenCalled();
            flush();
        }));

        // A removal below changes nothing here by itself, so where it sits is not worth a lookup,
        // which on some connectors is a request per object.
        it('looks up nothing for a removal below this folder', () => {
            nav.setPrefix('a/b/');
            s3.ancestors.mockClear();

            changes$.next({ storage: bucket, parentId: 'a/b/deeper/', entryIsFolder: false,
                entry: { row: { ...item('a/b/deeper/x.txt'), parentId: 'a/b/deeper/' }, gone: true } });

            expect(s3.ancestors).not.toHaveBeenCalled();
        });

        // Nothing on screen changes when the folder shown, or one above it, is left empty:
        // the pane shows it either way.
        it('lists nothing for removals that left this folder or one above it', fakeAsync(() => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            removalsEnded('a/b/', 'a/', '');
            flush();

            expect(s3.listItems).not.toHaveBeenCalled();
        }));

        it('lists nothing for removals that left a folder of another storage', fakeAsync(() => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            foldersLeft$.next({ storage: { ...bucket, rootId: 'other' }, folderIds: ['a/b/deeper/'] });
            flush();

            expect(s3.listItems).not.toHaveBeenCalled();
        }));

        it('reloads for a flat upload into the current folder', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false });

            // The listing must still reload. Without this line the test passes with
            // no subscription at all, which is exactly the state it has to reject.
            expect(s3.listItems).toHaveBeenCalled();
        });

        it('refreshes for a folder created two levels down', () => {
            nav.setPrefix('');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'reports/q3/', entryIsFolder: true });

            expect(s3.listItems).toHaveBeenCalled();
        });

        // Fails under sameScopedStorage: every other test here uses an unscoped ref
        // on both sides, so reverting the filter would leave them all green.
        it('reloads for a change published against a scoped ref on the same bucket', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({
                storage: { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' },
                parentId: 'a/b/',
                entryIsFolder: false,
            });

            expect(s3.listItems).toHaveBeenCalled();
        });

        // A file landing in or leaving an ancestor changes neither this listing nor
        // its subfolders. Reacting re-lists once per object of an upload the user
        // started somewhere else, and blanks whatever they had expanded here.
        it('ignores a file change in an ancestor of the current folder', () => {
            nav.setPrefix('a/b/c/');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'a/', entryIsFolder: false });

            expect(s3.listItems).not.toHaveBeenCalled();
        });

        // A folder named gone above this one changes nothing here unless it holds this one.
        it('lists nothing when a folder that leaves above is not on the path', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'a/', entryIsFolder: true,
                entry: { row: item('a/elsewhere/'), gone: true } });

            expect(s3.listItems).not.toHaveBeenCalled();
        });

        it('reloads when a folder that leaves above holds the one on screen', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'a/', entryIsFolder: true,
                entry: { row: item('a/b/'), gone: true } });

            expect(s3.listItems).toHaveBeenCalled();
        });

        it('reloads when the folder on screen is deleted or moved away', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            // The folder on screen was moved away. A move's source side names the
            // folder it LEFT, which sits above this one.
            changes$.next({ storage: bucket, parentId: 'a/', entryIsFolder: true });

            expect(s3.listItems).toHaveBeenCalled();
        });

        describe('when the folder on screen is deleted', () => {
            const deleted = (id: string, staged = false) => changes$.next({
                storage: bucket, parentId: parentOf(id), entryIsFolder: true,
                entry: { row: item(id), gone: true },
                ...(staged ? { staged: true as const } : { deleted: true as const }),
            });

            it('goes to the folder that held it once the delete is sent', () => {
                nav.setPrefix('a/b/');

                deleted('a/b/');

                expect(component.prefix).toBe('a/');
            });

            it('goes above a deleted ancestor', () => {
                nav.setPrefix('a/b/c/');

                deleted('a/');

                expect(component.prefix).toBe('');
            });

            // Undo would bring the folder back with the user already gone.
            it('stays while the delete waits on Undo', () => {
                nav.setPrefix('a/b/');

                deleted('a/b/', true);

                expect(component.prefix).toBe('a/b/');
            });

            // A rename on the server publishes the old folder's removal too, then result$, which
            // the pane follows to the new name; leaving first would land it in the parent.
            it('stays for a rename or move, which it follows elsewhere', () => {
                nav.setPrefix('a/b/');

                changes$.next({ storage: bucket, parentId: 'a/', entryIsFolder: true,
                    entry: { row: item('a/b/'), gone: true } });

                expect(component.prefix).toBe('a/b/');
            });

            it('stays for a sibling that only shares a prefix of its name', () => {
                nav.setPrefix('a/bc/');

                deleted('a/b/');

                expect(component.prefix).toBe('a/bc/');
            });
        });

        const row = (name: string): ExplorerItem => ({
            id: `a/b/${name}`, parentId: 'a/b/', name, displayPath: `a/b/${name}`,
            isFolder: false, extension: 'txt', size: 1, lastModified: 'x',
        });

        it('adds a spliced row without listing the folder', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false,
                entry: { row: row('new.txt') } });

            expect(s3.listItems).not.toHaveBeenCalled();
            expect(component.rows.map(r => r.name)).toContain('new.txt');
        });

        // The file list re-measures its columns on the id, not on the rows array, so
        // the pane's half of that contract is that a splice leaves it alone.
        it('marks a fresh listing and not a splice', () => {
            nav.setPrefix('a/b/');
            const listed = component.listingId;

            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false,
                entry: { row: row('new.txt') } });
            expect(component.listingId, 'a splice').toBe(listed);

            component.refresh();
            expect(component.listingId, 'a fresh listing').toBe(listed + 1);
        });

        // A folder transfer reports the same entry once per object. Nothing may re-render
        // per object: a new rows reference re-initialises the table's scroller.
        it('holds one row and one array reference across twenty identical entries', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();
            const entry = { row: row('same.txt') };

            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false, entry });
            const afterFirst = component.rows;
            for (let i = 0; i < 19; i++) {
                changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false, entry });
            }

            expect(s3.listItems).not.toHaveBeenCalled();
            expect(component.rows.filter(r => r.name === 'same.txt').length).toBe(1);
            expect(component.rows).toBe(afterFirst);
        });

        it('does not splice an entry from a subfolder in as a row of this one', () => {
            nav.setPrefix('a/b/');

            changes$.next({ storage: bucket, parentId: 'a/b/deeper/', entryIsFolder: false,
                entry: { row: row('deep.txt') } });

            expect(component.rows.map(r => r.name)).not.toContain('deep.txt');
        });

        // The listing already in flight was issued BEFORE this mutation, so it would
        // overwrite a spliced row with a snapshot that predates it.
        it('applies a change that raced a listing once that listing lands, without re-listing', () => {
            nav.setPrefix('a/b/');
            const listing = new Subject<{
                rows: ExplorerItem[];
            }>();
            s3.listItems.mockReturnValue(listing);
            component.refresh();
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false,
                entry: { row: row('raced.txt') } });
            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false,
                entry: { row: row('old.txt'), gone: true } });
            listing.next({ rows: [row('old.txt'), row('kept.txt')] });
            listing.complete();

            expect(s3.listItems).not.toHaveBeenCalled();
            expect(component.rows.map(r => r.name).sort()).toEqual(['kept.txt', 'raced.txt']);
        });

        it('drops a held change when the pane leaves the folder before its listing lands', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockReturnValue(new Subject<{
                rows: ExplorerItem[];
            }>());
            component.refresh();
            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false,
                entry: { row: row('raced.txt') } });
            s3.listItems.mockReturnValue(items('other/real.txt'));

            nav.setPrefix('other/');

            expect(component.rows.map(r => r.name)).toEqual(['real.txt']);
        });

        it('keeps the rows up without the loading mask while a change re-lists the folder', () => {
            s3.listItems.mockReturnValue(items('a/b/x.txt'));
            nav.setPrefix('a/b/');
            s3.listItems.mockReturnValue(new Subject<{
                rows: ExplorerItem[];
            }>());

            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false });

            expect(s3.listItems).toHaveBeenCalled();
            expect(component.loading).toBe(false);
            expect(component.rows.map(r => r.name)).toEqual(['x.txt']);
        });

        // Held changes belong to the listing they waited for, not to a folder name: the new
        // listing was issued after the change, so it already shows it.
        it('does not replay a held change into a later listing of the same folder', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockReturnValue(new Subject<{
                rows: ExplorerItem[];
            }>());
            component.refresh();
            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false,
                entry: { row: row('raced.txt') } });
            s3.listItems.mockReturnValue(new Subject<{
                rows: ExplorerItem[];
            }>());
            nav.setPrefix('other/');
            s3.listItems.mockReturnValue(items('a/b/real.txt'));

            nav.setPrefix('a/b/');

            expect(component.rows.map(r => r.name)).toEqual(['real.txt']);
        });

        it('does not splice a held change into another bucket at the same path', () => {
            nav.setPrefix('');
            const first = new Subject<{
                rows: ExplorerItem[];
            }>();
            s3.listItems.mockReturnValue(first);
            component.refresh();
            changes$.next({ storage: bucket, parentId: '', entryIsFolder: false,
                entry: { row: item('from-b.txt') } });
            s3.listItems.mockReturnValue(items('in-b2.txt'));

            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b2' });
            first.next({ rows: [item('old-b.txt')] });

            expect(component.rows.map(r => r.name)).toEqual(['in-b2.txt']);
        });

        it('still re-lists after a failed listing when a reload was asked for meanwhile', fakeAsync(() => {
            s3.listItems.mockReturnValue(items('a/b/x.txt'));
            nav.setPrefix('a/b/');
            const failing = new Subject<{
                rows: ExplorerItem[];
            }>();
            s3.listItems.mockReturnValue(failing);
            component.refresh();
            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: true });
            s3.listItems.mockClear();
            s3.listItems.mockReturnValue(items('a/b/x.txt', 'a/b/y.txt'));

            failing.error(new Error('blip'));
            tick(300); // RELOAD_THROTTLE_MS

            expect(s3.listItems).toHaveBeenCalled();
            expect(component.rows.map(r => r.name)).toEqual(['x.txt', 'y.txt']);
            flush();
        }));

        it('does not hold changes for a listing that ended with no page', () => {
            nav.setPrefix('a/b/');
            s3.listItems.mockReturnValue(EMPTY);
            component.refresh();
            s3.listItems.mockClear();
            s3.listItems.mockReturnValue(items('a/b/listed.txt'));

            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false,
                entry: { row: row('later.txt') } });

            // The rows are no listing's, so the change re-lists rather than waiting forever.
            expect(s3.listItems).toHaveBeenCalled();
            expect(component.rows.map(r => r.name)).toEqual(['listed.txt']);
            expect(component.loading).toBe(false);
        });

        // Cancelling the listing per reload request meant that, with a listing slower than the
        // throttle, none landed until the transfer ended.
        it('lets a listing in flight land, then lists once more, when a reload is asked for meanwhile', fakeAsync(() => {
            nav.setPrefix('a/b/');
            const inFlight = new Subject<{
                rows: ExplorerItem[];
            }>();
            s3.listItems.mockReturnValue(inFlight);
            component.refresh();
            s3.listItems.mockClear();
            s3.listItems.mockReturnValue(items('a/b/after.txt'));

            for (let i = 0; i < 5; i++) {
                changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false });
                tick(400);
            }
            expect(s3.listItems, 'the listing in flight is not cancelled').not.toHaveBeenCalled();

            inFlight.next({ rows: [row('before.txt')] });
            inFlight.complete();
            tick(400);

            expect(s3.listItems).toHaveBeenCalledTimes(1);
            expect(component.rows.map(r => r.name)).toEqual(['after.txt']);
            flush();
        }));

        // Files leaving a subfolder change nothing here until it empties: one re-list, not one
        // per object.
        it('re-lists once for removals below, when they end', fakeAsync(() => {
            nav.setPrefix('a/');
            s3.listItems.mockClear();

            for (let i = 0; i < 20; i++) {
                changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false,
                    entry: { row: row(`f${i}.txt`), gone: true } });
                tick(1500);
            }
            expect(s3.listItems).not.toHaveBeenCalled();

            removalsEnded('a/b/', 'a/b/c/');
            tick(1000);
            expect(s3.listItems).toHaveBeenCalledTimes(1);
            flush();
        }));

        // The kept rows are still this folder's, so what was held for the failed re-list
        // applies to them.
        it('applies held changes to the rows a failed re-list kept', () => {
            s3.listItems.mockReturnValue(items('a/b/x.txt', 'a/b/gone.txt'));
            nav.setPrefix('a/b/');
            const failing = new Subject<{
                rows: ExplorerItem[];
            }>();
            s3.listItems.mockReturnValue(failing);
            component.refresh();
            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false,
                entry: { row: row('gone.txt'), gone: true } });

            failing.error(new Error('blip'));

            expect(component.rows.map(r => r.name)).toEqual(['x.txt']);
        });

        // A removed row must not come back with a page fetched before it left.
        it('keeps a removed row out of a later page of the folder', () => {
            s3.listItemsPage!.mockImplementation((_sd: any, _id: string, opts?: any) => of(opts?.token
                ? { rows: [row('m.txt'), row('n.txt')] }
                : { rows: [row('a.txt')], nextToken: 't1' }));
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false,
                entry: { row: row('m.txt'), gone: true } });
            component.loadMore();

            expect(component.rows.map(r => r.name)).toEqual(['a.txt', 'n.txt']);
            expect(s3.listItems).not.toHaveBeenCalled();
        });

        // A delete still waiting on its Undo has not reached the server.
        it('lists nothing for a removal below that waits on its Undo', fakeAsync(() => {
            nav.setPrefix('a/');
            s3.listItems.mockClear();

            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false, staged: true,
                entry: { row: row('x.txt'), gone: true } });
            tick(5000);

            expect(s3.listItems).not.toHaveBeenCalled();
            flush();
        }));

        it('still shows the loading mask for the toolbar\'s own Refresh', () => {
            s3.listItems.mockReturnValue(items('a/b/x.txt'));
            nav.setPrefix('a/b/');
            s3.listItems.mockReturnValue(new Subject<{
                rows: ExplorerItem[];
            }>());

            component.refresh();

            expect(component.loading).toBe(true);
        });

        // Everything the splice cannot handle still re-lists, and a folder transfer
        // publishes that per object. Leading keeps a single action instant; trailing
        // guarantees the last change in the burst is seen.
        it('collapses a burst of reload-path changes into two listings', fakeAsync(() => {
            nav.setPrefix('a/b/');
            s3.listItems.mockClear();

            for (let i = 0; i < 20; i++) {
                changes$.next({ storage: bucket, parentId: 'a/b/deeper/', entryIsFolder: false });
            }
            tick(300); // RELOAD_THROTTLE_MS

            expect(s3.listItems).toHaveBeenCalledTimes(2);
            flush();
        }));

        // A failed listing leaves the PREVIOUS folder's rows on screen under the new
        // folder's breadcrumb. Splicing into them would merge two folders and look
        // freshly loaded; re-listing is what heals it.
        it('re-lists rather than splicing into rows a failed listing left behind', () => {
            s3.listItems.mockReturnValue(items('a/b/stale.txt'));
            nav.setPrefix('a/b/');
            s3.listItems.mockReturnValue(throwError(() => new Error('listing failed')));
            nav.setPrefix('other/');
            s3.listItems.mockClear();
            s3.listItems.mockReturnValue(items('other/real.txt'));

            changes$.next({
                storage: bucket, parentId: 'other/', entryIsFolder: false,
                entry: { row: {
                        id: 'other/new.txt', parentId: 'other/', name: 'new.txt',
                        displayPath: 'other/new.txt', isFolder: false, extension: 'txt',
                        size: 1, lastModified: 'x',
                    } },
            });

            expect(s3.listItems).toHaveBeenCalled();
            expect(component.rows.map(r => r.name)).not.toContain('stale.txt');
        });

        it('drops a spliced-away row from the selection', () => {
            s3.listItems.mockReturnValue(items('a/b/x.txt', 'a/b/y.txt'));
            nav.setPrefix('a/b/');
            const gone = component.rows.find(r => r.name === 'x.txt')!;
            component.onSelectionChange([gone]);

            changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false,
                entry: { row: gone, gone: true } });

            expect(component.rows.map(r => r.name)).toEqual(['y.txt']);
            expect(component.selection).toEqual([]);
        });

        // A fresh upload/paste synthesises its row before the server has answered for
        // it, and an absent permission resolves to the connection maximum — so a row
        // landing under a narrower folder grant must not borrow the wider connection
        // level, which the server would refuse the moment an action tried to use it.
        describe('permission on a row spliced in with none of its own', () => {

            it('takes the folder\'s resolved level, not the connection maximum', () => {
                nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'FULL' });
                s3.listItems.mockReturnValue(of({ rows: [], folderPermission: 'WRITE' }));
                nav.setPrefix('a/b/');

                changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false,
                    entry: { row: row('new.txt') } });

                expect(component.rows.find(r => r.name === 'new.txt')?.permission).toBe('WRITE');
            });

            it('keeps its own permission even when it differs from the folder\'s', () => {
                nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'FULL' });
                s3.listItems.mockReturnValue(of({ rows: [], folderPermission: 'WRITE' }));
                nav.setPrefix('a/b/');

                changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false,
                    entry: { row: { ...row('new.txt'), permission: 'READ' } } });

                expect(component.rows.find(r => r.name === 'new.txt')?.permission).toBe('READ');
            });

            it('stays permission-less when nothing has answered for the folder', () => {
                nav.setPrefix('a/b/');

                changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false,
                    entry: { row: row('new.txt') } });

                expect(component.rows.find(r => r.name === 'new.txt')?.permission).toBeUndefined();
            });

            // A per-object grant can be narrower than the folder it sits in. Re-uploading
            // over such a file synthesises a permission-less row, and stamping the folder's
            // level onto it would widen the gate until the next listing.
            it('leaves an existing row narrower than the folder alone', () => {
                nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'FULL' });
                s3.listItems.mockReturnValue(of({
                    rows: [{ ...row('doc.txt'), permission: 'READ' as const }],
                    folderPermission: 'WRITE',
                }));
                nav.setPrefix('a/b/');

                changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false,
                    entry: { row: row('doc.txt') } });

                expect(component.rows.find(r => r.name === 'doc.txt')?.permission).toBe('READ');
            });

            it('holds one array reference across identical entries once the level is stamped', () => {
                nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'FULL' });
                s3.listItems.mockReturnValue(of({ rows: [], folderPermission: 'WRITE' }));
                nav.setPrefix('a/b/');
                const entry = { row: row('new.txt') };
                changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false, entry });
                const afterFirst = component.rows;

                changes$.next({ storage: bucket, parentId: 'a/b/', entryIsFolder: false, entry });

                expect(component.rows).toBe(afterFirst);
            });
        });
    });

    describe('search and locate', () => {

        it('scopes the search dialog to the current folder', () => {
            nav.setPrefix('a/b/');
            component.openSearch();
            expect(component.searchDialogVisible).toBe(true);
            expect(component.searchScope!.prefix).toBe('a/b/');
        });

        it('opens the dialog scoped to a folder requested from the item menu', () => {
            searchFolder$.next({ storageDescriptor: { connectionId: 'c', rootId: 'b' }, prefix: 'reports/' });
            expect(component.searchDialogVisible).toBe(true);
            expect(component.searchScope!.prefix).toBe('reports/');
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

        it('navigates to the located key\'s folder and marks it for selection', () => {
            component.onSearchLocate({ bucket: 'b', key: 'a/b/notes.txt' } as any);
            expect(nav.prefix).toBe('a/b/');
            expect(component.searchDialogVisible).toBe(false);
        });

        it('locates a key at the bucket root', () => {
            component.onSearchLocate({ bucket: 'b', key: 'top.txt' } as any);
            expect(nav.prefix).toBe('');
        });

        // No tree reveal here: the row is present as soon as its folder renders,
        // so selection is applied on arrival (the file list scrolls to it).
        it('selects the located row once the folder listing arrives', () => {
            s3.listItems.mockReturnValue(items('a/b/notes.txt'));

            component.onSearchLocate({ bucket: 'b', key: 'a/b/notes.txt' } as any);

            expect(nav.selection.map(r => r.id)).toEqual(['a/b/notes.txt']);
            expect(component.pendingSelectionId).toBeNull();
        });

        // Only a scoped connection can tell an id from a relative key; this fails
        // against the half-done port that matches r.id against a relative pending value.
        it('selects the located row on a SCOPED connection', () => {
            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' });
            s3.listItems.mockReturnValue(items('team/docs/a/b/notes.txt'));

            component.onSearchLocate({ bucket: 'b', key: 'team/docs/a/b/notes.txt' } as any);

            expect(nav.selection.map(r => r.id)).toEqual(['team/docs/a/b/notes.txt']);
            expect(component.pendingSelectionId).toBeNull();
        });

        // The scoped selection test above stubs a fixed listing, so it never sees the
        // folder that was navigated to. This is the one that would catch a locate that
        // re-prefixes an already-absolute key into team/docs/team/docs/a/b/.
        it('navigates to the absolute folder id on a SCOPED connection', () => {
            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' });

            component.onSearchLocate({ bucket: 'b', key: 'team/docs/a/b/notes.txt' } as any);

            expect(nav.prefix).toBe('team/docs/a/b/');
        });

        // The listing for the target's folder may still be in flight, so the key
        // stays pending rather than being dropped on the first empty result.
        it('keeps the key pending while the located row is absent', () => {
            s3.listItems.mockReturnValue(of({ rows: [] }));
            component.onSearchLocate({ bucket: 'b', key: 'a/b/gone.txt' } as any);
            expect(nav.selection).toEqual([]);
            expect(component.pendingSelectionId).toBe('a/b/gone.txt');
        });

        it('discards a pending locate when the user navigates elsewhere', () => {
            s3.listItems.mockReturnValue(of({ rows: [] }));
            component.onSearchLocate({ bucket: 'b', key: 'a/b/gone.txt' } as any);
            expect(component.pendingSelectionId).toBe('a/b/gone.txt');

            component.onFolderTreeSelect({ folderId: 'elsewhere' });

            expect(component.pendingSelectionId).toBeNull();
        });
    });

    // A place the assistant links to: the pane on screen moves itself, and shows what it names.
    describe('a reveal', () => {
        let panes: ExplorerPanesService;
        const scope = { connectionId: 'c', rootId: 'b' };
        const reveal = (id: string, view = false) => panes.showAt(scope, parentOf(id), false, { id, view });

        beforeEach(() => {
            panes = TestBed.inject(ExplorerPanesService);
            panes.setDescriptor(panes.panes[0].id, scope);
            s3.listItems.mockImplementation((_sd: unknown, id: string) => id === 'a/'
                ? items('a/b.txt', 'a/c.txt', 'a/docs/')
                : id === '' ? items('a/', 'top.txt') : of({ rows: [] }));
        });

        it('opens a folder in place, and selects a file in its folder', () => {
            reveal('a/');
            expect(nav.prefix).toBe('a/');

            reveal('a/c.txt');
            expect(nav.prefix).toBe('a/');
            expect(nav.selection.map(r => r.id)).toEqual(['a/c.txt']);
            expect(actions.open).not.toHaveBeenCalled();
        });

        it('opens a folder written without its slash', () => {
            reveal('a/docs');
            expect(nav.prefix).toBe('a/docs/');
        });

        it('opens the file as a double-click would when asked', () => {
            reveal('a/b.txt', true);
            expect(nav.selection.map(r => r.id)).toEqual(['a/b.txt']);
            expect(actions.open).toHaveBeenCalledWith(scope, expect.objectContaining({ id: 'a/b.txt' }), component.rows);
        });

        // The folder's first page need not hold it: the row the lookup gave stands in.
        it('shows a file its folder\'s first page does not hold', () => {
            s3.item!.mockImplementation((_sd: unknown, id: string) => of(id === 'a/far.txt' ? item('a/far.txt') : undefined));
            reveal('a/far.txt');
            expect(component.rows.map(r => r.id)).toContain('a/far.txt');
            expect(nav.selection.map(r => r.id)).toEqual(['a/far.txt']);
        });

        it('lands something gone on the nearest folder still there, says so and opens nothing', () => {
            reveal('a/old/gone.txt', true);
            expect(nav.prefix).toBe('a/');
            expect(nav.selection).toEqual([]);
            expect(actions.open).not.toHaveBeenCalled();
            expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'gone.txt isn\'t there any more.' }));
        });

        it('leaves a reveal for another storage alone, and acts on one only once', () => {
            panes.showAt({ connectionId: 'c', rootId: 'other' }, 'a/', false, { id: 'a/b.txt', view: false });
            expect(nav.prefix).toBe('');

            reveal('a/b.txt');
            nav.setPrefix('');
            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'FULL' } as any);
            expect(nav.prefix).toBe('');
        });

        // Landing at the end of the rows loaded asks for the next page, which would sort in ahead
        // of the row; showing it until the user acts read a whole folder page after page.
        it('holds further pages while the row it landed on is shown, until the user acts', () => {
            s3.listItemsPage!.mockImplementation((_sd: unknown, id: string, opts?: { token?: string }) => id !== 'a/'
                ? of({ rows: [] })
                : of(opts?.token ? { rows: [item('a/m.txt')] } : { rows: [item('a/b.txt')], nextToken: 't1' }));
            s3.item!.mockImplementation((_sd: unknown, id: string) => of(id === 'a/z.txt' ? item('a/z.txt') : undefined));
            reveal('a/z.txt');
            expect(nav.selection.map(r => r.id)).toEqual(['a/z.txt']);

            component.loadMore();
            expect(component.rows.map(r => r.id)).toEqual(['a/b.txt', 'a/z.txt']);

            // The list does not ask twice: what it asked for meanwhile is shown when the user acts.
            fixture.nativeElement.dispatchEvent(new Event('wheel'));
            expect(component.rows.map(r => r.id)).toEqual(['a/b.txt', 'a/m.txt', 'a/z.txt']);
        });

        it('opens a link to the bucket on a scoped connection at the scope\'s root', () => {
            const scoped = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' };
            nav.setStorageDescriptor(scoped);
            panes.setDescriptor(panes.panes[0].id, scoped);
            nav.setPrefix('team/a/');
            panes.showAt(scoped, undefined, false, { id: '', view: false });
            expect(nav.prefix).toBe('team/');
        });

        // A link shows: where viewing is withdrawn, the eye selects the file and starts no download.
        it('opens nothing where the file cannot be viewed', () => {
            s3.itemCapabilities.mockReturnValue({ view: false });
            reveal('a/b.txt', true);
            expect(nav.selection.map(r => r.id)).toEqual(['a/b.txt']);
            expect(actions.open).not.toHaveBeenCalled();
        });

        it('opens a folder link at once, before it is looked up', () => {
            const answer = new Subject<ExplorerItem | undefined>();
            s3.item!.mockReturnValue(answer);
            reveal('a/');
            expect(nav.prefix).toBe('a/');
        });

        // A connector that cannot describe the file: the listing finds it, and the eye still opens it.
        it('opens a file the listing finds when the lookup is refused', () => {
            s3.item!.mockReturnValue(throwError(() => new Error('refused')));
            reveal('a/b.txt', true);
            expect(nav.selection.map(r => r.id)).toEqual(['a/b.txt']);
            expect(actions.open).toHaveBeenCalledWith(scope, expect.objectContaining({ id: 'a/b.txt' }), component.rows);
        });

        it('drops a lookup the user moved on from', () => {
            const answer = new Subject<ExplorerItem | undefined>();
            s3.item!.mockReturnValue(answer);
            reveal('a/b.txt');
            component.onFolderTreeSelect({ folderId: 'elsewhere/' });
            answer.next(item('a/b.txt'));
            expect(nav.prefix).toBe('elsewhere/');
        });
    });

    describe('location permission', () => {

        beforeEach(() => {
            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'FULL' });
            fixture.detectChanges();
        });

        it('gates the location on the folder the tree selected, not the connection maximum', () => {
            component.onFolderTreeSelect({ folderId: 'invoices/', permission: 'READ' });

            expect(component.canWriteHere).toBe(false);
        });

        it('gates on the row a folder was opened through', () => {
            component.onOpenFolder({ ...item('invoices/'), permission: 'READ' });

            expect(component.canWriteHere).toBe(false);
        });

        it('falls back to the connection maximum before any folder is resolved', () => {
            expect(component.canWriteHere).toBe(true);

            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'READ' });

            expect(component.canWriteHere).toBe(false);
        });

        it('forgets the previous folder when navigating without an answer', () => {
            component.onOpenFolder({ ...item('invoices/'), permission: 'READ' });

            component.onBreadcrumbNavigate('');

            expect(component.canWriteHere, 'a stale READ must not leak onto a different folder').toBe(true);
        });

        // `...` is the one navigation route that carries no level of its own, so it has to
        // reach applyPrefix to have the previous folder's level cleared for it.
        it('forgets the previous folder when moving up through the parent row', () => {
            component.onOpenFolder({ ...item('invoices/'), permission: 'READ' });
            expect(component.canWriteHere, 'precondition').toBe(false);

            component.onOpenParent('');

            expect(nav.prefix, 'precondition: the move must have happened').toBe('');
            expect(component.canWriteHere, 'a stale READ must not leak onto the parent').toBe(true);
        });

        // Back/Forward reaches applyPrefix without passing through navigate(), so it is
        // the route that says whether applyPrefix really is the single funnel.
        it('forgets the previous folder when the URL moves on its own', () => {
            component.onOpenFolder({ ...item('invoices/'), permission: 'READ' });

            historyState = { storage: 'c:b' };
            queryParams$.next(convertToParamMap({ path: 'reports' }));

            expect(nav.prefix).toBe('reports/');
            expect(component.canWriteHere, 'a stale READ must not leak onto a different folder').toBe(true);
        });

        // The tree resolves the folder however the user got there; a click is only one
        // of those routes, and a reload never produces one.
        it('takes the level from a reveal that answered for the folder on screen', () => {
            nav.setPrefix('invoices/');

            component.onFolderResolved({ folderId: 'invoices/', permission: 'READ' });

            expect(component.canWriteHere).toBe(false);
        });

        // A reveal is asynchronous, so it can land after the user has moved on.
        it('ignores a reveal that answered for a folder we have left', () => {
            nav.setPrefix('reports/');

            component.onFolderResolved({ folderId: 'invoices/', permission: 'READ' });

            expect(component.canWriteHere, 'an answer for another folder must not gate this one').toBe(true);
        });

        /** listItems' shape when the listing answers for the folder it listed. */
        const listedAs = (permission: PlacePermission) => of({ rows: [], folderPermission: permission });

        // The folder's own marker row is stamped like every other, so the pane's own
        // listing answers for the folder without waiting on the sidebar.
        it('takes the level from the listing that loaded the folder', () => {
            s3.listItems.mockReturnValue(listedAs('READ'));

            component.onOpenParent('invoices/');

            expect(component.canWriteHere).toBe(false);
        });

        // A bucket root has no marker object, so the listing cannot answer for it.
        it('falls back to the connection maximum when the listing carries no marker', () => {
            s3.listItems.mockReturnValue(of({ rows: [] }));

            component.onOpenParent('invoices/');

            expect(component.canWriteHere, 'an unanswered folder must not read as denied').toBe(true);
        });

        // refresh$ re-lists, so a grant widened server-side is picked up without a reload.
        it('re-resolves the level on refresh', () => {
            s3.listItems.mockReturnValue(listedAs('READ'));
            component.onOpenParent('invoices/');
            expect(component.canWriteHere, 'precondition').toBe(false);

            s3.listItems.mockReturnValue(listedAs('FULL'));
            component.refresh();

            expect(component.canWriteHere).toBe(true);
        });

        // reveal() has several return paths before its emit — a folder whose sidebar entry
        // failed to list is one of them — and the pane must gate correctly through all of them.
        it('gates from the listing when the tree never resolves the folder', () => {
            s3.listItems.mockReturnValue(listedAs('READ'));

            component.onOpenParent('invoices/');

            expect(component.canWriteHere, 'the pane must not depend on the folder tree').toBe(false);
        });

        // The tree answers off the parent's listing of the folder as a child row, which is
        // an answer the pane's own foldersOnly-free listing may not have.
        it('keeps a listing answer when a later reveal has none', () => {
            s3.listItems.mockReturnValue(listedAs('READ'));
            component.onOpenParent('invoices/');

            component.onFolderResolved({ folderId: 'invoices/', permission: undefined });

            expect(component.canWriteHere, 'an unanswered reveal must not erase the listing answer').toBe(false);
        });

        // The bucket selector emits a bucketless descriptor on a connection change, which
        // the folder stream filters out — so nothing navigates and applyPrefix never runs.
        it('forgets the resolved level when the connection changes', () => {
            component.onFolderResolved({ folderId: '', permission: 'READ' });
            expect(component.canWriteHere, 'precondition').toBe(false);

            nav.setStorageDescriptor({ connectionId: 'c2', rootId: '', permission: 'FULL' });

            expect(component.canWriteHere, "the previous connection's level must not gate the new one").toBe(true);
        });

        it('gates delete on the weakest level across the selection', () => {
            component.selection = [{ ...item('a/'), permission: 'FULL' },
                { ...item('b.txt'), permission: 'READ' }];

            expect(component.canDeleteSelection).toBe(false);
        });

        it('allows delete when every selected item permits it', () => {
            component.selection = [{ ...item('a.txt'), permission: 'FULL' },
                { ...item('b.txt'), permission: 'FULL' }];

            expect(component.canDeleteSelection).toBe(true);
        });

        it('gates delete on the folder on screen when nothing is selected', () => {
            component.onFolderTreeSelect({ folderId: 'invoices/', permission: 'READ' });

            expect(component.canDeleteSelection).toBe(false);
        });

        // The two gates and the reasons reach the toolbar only through the template, and
        // a binding onto an input that no longer exists is not a build error.
        it('hands the toolbar both gates and both reasons', () => {
            component.onFolderTreeSelect({ folderId: 'invoices/', permission: 'READ' });
            fixture.detectChanges();

            const toolbar = stampToolbar((component as any).toolbarActionsTemplate);

            expect(toolbar.canWriteHere, 'location').toBe(false);
            expect(toolbar.canDeleteSelection, 'selection').toBe(false);
            expect(toolbar.locationDenyReason).toBe('You have read only access to invoices');
            expect(toolbar.selectionDenyReason).toBe('You have read only access to invoices');
        });

        // A read-only level greys the write controls; a place that takes no writes at all, an
        // archive's, leaves them out, and with them the changes to what is in it.
        it('leaves the write controls out inside an archive, asking the folder rather than its id', () => {
            s3.itemCapabilities.mockImplementation(row => row.id === 'bundle.zip!/'
                ? { write: false, rename: false, delete: false } : {});
            component.onFolderTreeSelect({ folderId: 'bundle.zip!/', permission: 'READ' });
            fixture.detectChanges();

            const toolbar = stampToolbar((component as any).toolbarActionsTemplate);

            expect(s3.itemCapabilities).toHaveBeenCalledWith(expect.objectContaining({ id: 'bundle.zip!/', isFolder: true }));
            expect(toolbar.writableHere).toBe(false);
            expect(toolbar.caps.rename).toBe(false);
            expect(toolbar.caps.delete).toBe(false);
            expect(toolbar.caps.download, 'reading out of it stays').toBe(true);

            component.onFolderTreeSelect({ folderId: 'invoices/', permission: 'READ' });
            fixture.detectChanges();

            const outside = stampToolbar((component as any).toolbarActionsTemplate);
            expect(outside.writableHere).toBe(true);
            expect(outside.caps.delete).toBe(true);
        });

        // The empty state offers Refresh on a connector that never writes, and only there: an
        // archive's folders keep the level's reason.
        it('calls a place never written only where the connector never writes', () => {
            s3.itemCapabilities.mockImplementation(row => row.id === 'bundle.zip!/' ? { write: false } : {});
            component.onFolderTreeSelect({ folderId: 'bundle.zip!/', permission: 'READ' });
            expect(component.neverWrittenHere).toBe(false);

            s3.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, write: false });
            component.onFolderTreeSelect({ folderId: 'invoices/', permission: 'FULL' });
            expect(component.neverWrittenHere).toBe(true);
        });

        // The main shape: a FULL connection holding a READ folder, read at the scope
        // root where the location resolves to FULL. A reason taken from the location is empty
        // there, so Cut and Delete greyed out with nothing to say for themselves.
        it('explains a selection denial the location does not cause', () => {
            component.selection = [{ ...item('invoices/'), permission: 'READ' }];
            fixture.detectChanges();

            const toolbar = stampToolbar((component as any).toolbarActionsTemplate);

            expect(toolbar.canWriteHere, 'the root permits writing').toBe(true);
            expect(toolbar.canDeleteSelection, 'the selection does not').toBe(false);
            expect(toolbar.locationDenyReason, 'nothing is withheld here').toBe('');
            expect(toolbar.selectionDenyReason)
                .toBe('You have read only access to the selected items');
        });

        it('names the folder in the selection reason while nothing is selected', () => {
            component.onFolderTreeSelect({ folderId: 'invoices/', permission: 'NONE' });

            expect(component.selectionDenyReason)
                .toBe('You can browse invoices but not change it');
        });

        it('has nothing to explain while the level withholds nothing', () => {
            expect(component.locationDenyReason, 'FULL').toBe('');

            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });

            expect(component.locationDenyReason, 'nobody restricted it').toBe('');
        });

        it('names the folder the greyed controls belong to', () => {
            component.onFolderTreeSelect({ folderId: 'invoices/', permission: 'READ' });

            expect(component.locationDenyReason).toBe('You have read only access to invoices');
        });

        it('names the bucket at a bucket root', () => {
            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'READ' });

            expect(component.locationDenyReason).toBe('You have read only access to b');
        });

        it('names the scope folder at a scoped root, not the connection', () => {
            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'media', rootPrefix: 'marketing/', permission: 'READ' });

            expect(component.locationDenyReason).toBe('You have read only access to marketing');
        });

        it('spells out a browse-only level rather than calling it access', () => {
            component.onFolderTreeSelect({ folderId: 'invoices/', permission: 'NONE' });

            expect(component.locationDenyReason).toBe('You can browse invoices but not change it');
        });

        // Rows carry a level only where sharing exists; a row that arrived without one
        // must not weigh less than the connection it came from.
        it('falls back to the connection maximum for a selected row carrying no level', () => {
            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'READ' });
            component.selection = [item('a.txt')];

            expect(component.canDeleteSelection).toBe(false);
        });
    });

    it('persists the prefix on folder-tree navigation', () => {
        component.onFolderTreeSelect({ folderId: 'recordings/2026-05/' });
        expect(state.saveCurrentPrefix).toHaveBeenCalledWith({ connectionId: 'c', rootId: 'b' }, 'recordings/2026-05/');
        expect(nav.prefix).toBe('recordings/2026-05/');
    });

    // The folder tree reveals off its [folderId] binding, so `prefix` is the whole
    // contract between this component and the tree — no imperative reveal call and
    // no @ViewChild timing to get wrong.
    it('exposes the current folder id for the folder-tree binding', () => {
        nav.setPrefix('reports/2026/');
        expect(component.prefix).toBe('reports/2026/');
    });

    it('restores each bucket\'s saved prefix when switching buckets', () => {
        state.getCurrentPrefix.mockImplementation((sd: any) => (sd.rootId === 'b1' ? 'folderA' : 'folderB'));
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b1' });
        expect(nav.prefix).toBe('folderA/');
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b2' });
        expect(nav.prefix).toBe('folderB/');
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b1' });
        expect(nav.prefix).toBe('folderA/');
    });

    // Cloning a pane gives two panes the same storage, so storage identity alone no
    // longer says which pane a row-menu action came from. The click that opened
    // the menu focused its pane, so that is the one that answers.
    describe('a menu action answers in one pane only', () => {
        it('opens the upload dialog in the pane being acted in', () => {
            uploadRequest$.next({ storageDescriptor: { connectionId: 'c', rootId: 'b' }, prefix: 'x/' });

            expect(component.emptyFolderUploadDialogVisible).toBe(true);
            expect(component.uploadTargetPrefix).toBe('x/');
        });

        it('leaves it closed in a pane sharing that storage but not being acted in', () => {
            TestBed.inject(ExplorerPanesService).add();

            uploadRequest$.next({ storageDescriptor: { connectionId: 'c', rootId: 'b' }, prefix: 'x/' });

            expect(component.emptyFolderUploadDialogVisible).toBe(false);
        });

        it('opens the search dialog in the pane being acted in', () => {
            searchFolder$.next({ storageDescriptor: { connectionId: 'c', rootId: 'b' }, prefix: 'x/' });

            expect(component.searchDialogVisible).toBe(true);
        });

        it('leaves the search dialog closed in a pane not being acted in', () => {
            TestBed.inject(ExplorerPanesService).add();

            searchFolder$.next({ storageDescriptor: { connectionId: 'c', rootId: 'b' }, prefix: 'x/' });

            expect(component.searchDialogVisible).toBe(false);
        });

        it('records where it navigated against its own pane', () => {
            const panes = TestBed.inject(ExplorerPanesService);

            component.onFolderTreeSelect({ folderId: 'recordings/2026-05/' });

            expect(panes.panes[0].prefix).toBe('recordings/2026-05/');
        });

        // The bucket's shared memory decides where every pane on it reopens, so a
        // pane the user is not in must not rewrite it.
        it('does not rewrite the bucket folder from a pane not being acted in', () => {
            TestBed.inject(ExplorerPanesService).add();
            state.saveCurrentPrefix.mockClear();

            component.onFolderTreeSelect({ folderId: 'somewhere/' });

            expect(nav.prefix).toBe('somewhere/');
            expect(state.saveCurrentPrefix).not.toHaveBeenCalled();
        });
    });

    it('does not declare the shared confirm dialog or downloader', () => {
        expect(fixture.nativeElement.querySelector('p-confirmDialog')).toBeNull();
        expect(fixture.nativeElement.querySelector('app-file-downloader')).toBeNull();
    });

    // S3 cannot express either of these: mapListing derives isFolder from a
    // trailing slash and name by substring, so both are unrepresentable there.
    describe('with an opaque-id connector', () => {

        it('opens the second of two folders that share a name', () => {
            applyOpaqueNodes(s3, [
                { id: 'n1', parentId: '', name: 'Reports', isFolder: true },
                { id: 'n2', parentId: '', name: 'Reports', isFolder: true },
                { id: 'n3', parentId: 'n2', name: 'second-only.txt', isFolder: false },
            ]);
            component.refresh();

            const second = component.rows.find(r => r.id === 'n2')!;
            component.onOpenFolder(second);

            expect(vi.mocked(s3.listItems).mock.lastCall[1]).toBe('n2');
            expect(component.rows.map(r => r.name)).toEqual(['second-only.txt']);
        });

        it('treats a file named a/b.txt as one item', () => {
            applyOpaqueNodes(s3, [
                { id: 'n1', parentId: '', name: 'a/b.txt', isFolder: false },
            ]);
            component.refresh();

            expect(component.rows.length).toBe(1);
            expect(component.rows[0].name).toBe('a/b.txt');
            expect(component.rows[0].isFolder).toBe(false);
        });
    });

    it('routes a chosen storage to the pane record', () => {
        const panes = TestBed.inject(ExplorerPanesService);
        const setDescriptor = vi.spyOn(panes, 'setDescriptor').mockImplementation(() => undefined);
        const sd = { connectionId: 'c1', rootId: 'b1' } as any;

        component.onStorageSelect(sd);

        expect(setDescriptor).toHaveBeenCalledWith(panes.panes[0].id, sd);
    });

    it('puts the storage chip on the identity line, wired to the pane record', () => {
        const panes = TestBed.inject(ExplorerPanesService);
        const setDescriptor = vi.spyOn(panes, 'setDescriptor').mockImplementation(() => undefined);
        fixture.detectChanges();
        const selector = fixture.debugElement.query(By.directive(BucketSelectorStubComponent));

        expect(selector.nativeElement.closest('.identity-line'), 'the chip is on the identity line').not.toBeNull();
        expect(selector.componentInstance.compact, 'the chip is the compact form').toBe(true);

        selector.componentInstance.bucketSelect.emit({ connectionId: 'c1', rootId: 'b1' });

        expect(setDescriptor).toHaveBeenCalled();
    });

    // The pane projects its close button through here. Without a slot it silently
    // vanishes, and the pane spec cannot see that: app-file-explorer is an unknown
    // element there, so the button renders with or without projection.
    it('projects the pane chrome onto the identity line', () => {
        const host = TestBed.createComponent(ProjectionHostComponent);
        host.detectChanges();

        expect((host.nativeElement as HTMLElement)
            .querySelector('.identity-line [data-testid="projected"]')).not.toBeNull();
    });

    it('tints the identity line while its pane is focused', () => {
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        const line = host.querySelector('.identity-line') as HTMLElement;
        host.parentElement!.classList.add('focused-pane');
        host.style.setProperty('--primary-color', 'rgb(1, 2, 3)');

        expect(getComputedStyle(line).boxShadow).toContain('rgb(1, 2, 3)');

        host.parentElement!.classList.remove('focused-pane');
        expect(getComputedStyle(line).boxShadow).toBe('none');
    });

    describe('item menu requests', () => {
        const row: ExplorerItem = { id: 'a/x.txt', parentId: 'a/', displayPath: 'a/x.txt',
            name: 'x.txt', isFolder: false, extension: 'txt' };

        it('names the folder on screen as the parent of a listed row', () => {
            (component as any).folderPermission = 'READ';
            const events: any[] = [];
            component.itemMenuRequests.subscribe(e => events.push(e));

            component.onItemMenu({ event: new MouseEvent('click'), item: row });

            expect(events[0].parentPermission).toBe('READ');
        });

        // So the menu's View walks the list as a double-click on the row does.
        it('offers a listed row\'s listing to the menu, and none for a tree node', () => {
            component.rows = [row];
            const events: any[] = [];
            component.itemMenuRequests.subscribe(e => events.push(e));

            component.onItemMenu({ event: new MouseEvent('click'), item: row });
            component.onItemMenu({ event: new MouseEvent('click'), item: row, parentPermission: undefined });

            expect(events[0].siblings()).toBe(component.rows);
            expect(events[1].siblings).toBeUndefined();
        });

        it('takes a tree node\'s own parent level, even an unknown one', () => {
            (component as any).folderPermission = 'READ';
            const events: any[] = [];
            component.itemMenuRequests.subscribe(e => events.push(e));

            component.onItemMenu({ event: new MouseEvent('click'), item: row, parentPermission: undefined });

            expect(events[0].parentPermission).toBeUndefined();
        });

        it('hands a listed row\'s menu the selection and the toolbar\'s actions on it', () => {
            const other: ExplorerItem = { ...row, id: 'a/y.txt', displayPath: 'a/y.txt', name: 'y.txt' };
            nav.setSelection([row, other]);
            const events: any[] = [];
            component.itemMenuRequests.subscribe(e => events.push(e));
            const deleteItems = vi.spyOn(component, 'deleteItems').mockImplementation(() => undefined);

            component.onItemMenu({ event: new MouseEvent('click'), item: row });
            events[0].selection.run.delete(events[0].selection.items);

            expect(events[0].selection.items).toEqual([row, other]);
            expect(deleteItems).toHaveBeenCalledWith([row, other]);
        });

        it('gives a folder-tree node no selection to act on', () => {
            nav.setSelection([row, { ...row, id: 'a/y.txt', name: 'y.txt' }]);
            const events: any[] = [];
            component.itemMenuRequests.subscribe(e => events.push(e));

            component.onItemMenu({ event: new MouseEvent('click'), item: row, parentPermission: undefined });

            expect(events[0].selection).toBeUndefined();
        });

        it('opens the rename dialog for the one selected row from the toolbar', () => {
            nav.setSelection([row]);

            component.rename(component.selection);

            expect(actions.rename.openDialog).toHaveBeenCalledWith({
                storageDescriptor: expect.objectContaining({ connectionId: 'c', rootId: 'b' }), item: row,
            });
        });

        it('renames only when given exactly one row', () => {
            component.rename([row, { ...row, id: 'a/y.txt', name: 'y.txt' }]);
            component.rename([]);

            expect(actions.rename.openDialog).not.toHaveBeenCalled();
        });

        it('explains a rename the folder on screen will not take', () => {
            (component as any).folderPermission = 'READ';
            nav.setSelection([{ ...row, permission: 'FULL' }]);

            expect(component.renameDenyReason).toBe('You have read only access to the folder it is in');
        });
    });

    describe('after a rename', () => {
        const sd = { connectionId: 'c', rootId: 'b' };
        const oldFolder: ExplorerItem = { id: 'a/old/', parentId: 'a/', displayPath: 'a/old/',
            name: 'old', isFolder: true, extension: '' };

        it('moves to the same place under the new name when it was inside the folder', () => {
            nav.setPrefix('a/old/sub/');
            fixture.detectChanges();

            renameResult$.next({ storage: sd, item: oldFolder, newId: 'a/new/', complete: true });

            expect(component.currentFolderId).toBe('a/new/sub/');
            // A reload lets ?path= win over the saved folder, so it must name the new path too.
            expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith([], expect.objectContaining({
                queryParams: { path: 'a/new/sub/' }, replaceUrl: true,
            }));
        });

        it('stays where it is after a partial rename', () => {
            nav.setPrefix('a/old/');
            fixture.detectChanges();

            renameResult$.next({ storage: sd, item: oldFolder, newId: 'a/new/', complete: false });

            expect(component.currentFolderId).toBe('a/old/');
        });

        it('stays where it is when it was not inside the folder', () => {
            nav.setPrefix('a/older/');
            fixture.detectChanges();

            renameResult$.next({ storage: sd, item: oldFolder, newId: 'a/new/', complete: true });

            expect(component.currentFolderId).toBe('a/older/');
        });

        it('stays where it is after a rename on another storage', () => {
            nav.setPrefix('a/old/sub/');
            fixture.detectChanges();

            renameResult$.next({ storage: { connectionId: 'c', rootId: 'other' }, item: oldFolder,
                newId: 'a/new/', complete: true });

            expect(component.currentFolderId).toBe('a/old/sub/');
        });

        it('stays where it is when a file named like its folder was renamed', () => {
            nav.setPrefix('a/old/');
            fixture.detectChanges();
            const oldFile: ExplorerItem = { ...oldFolder, id: 'a/old', displayPath: 'a/old', isFolder: false };

            renameResult$.next({ storage: sd, item: oldFile, newId: 'a/new', complete: true });

            expect(component.currentFolderId).toBe('a/old/');
        });

        it('leaves the saved folder to the rename service', () => {
            nav.setPrefix('a/old/sub/');
            fixture.detectChanges();
            state.saveCurrentPrefix.mockClear();

            renameResult$.next({ storage: sd, item: oldFolder, newId: 'a/new/', complete: true });

            expect(state.saveCurrentPrefix).not.toHaveBeenCalled();
        });

        it('drops the renamed item from the selection', () => {
            const other: ExplorerItem = { ...oldFolder, id: 'a/keep/', name: 'keep' };
            nav.setSelection([oldFolder, other]);

            renameResult$.next({ storage: sd, item: oldFolder, newId: 'a/new/', complete: true });

            expect(component.selection).toEqual([other]);
        });
    });

    describe('keyboard actions', () => {
        const SD = { connectionId: 'c', rootId: 'b' };
        let current: ExplorerItem | null;

        beforeEach(() => {
            current = null;
            (component as any).fileList = { currentItem: () => current };
        });

        const rowsOf = (rows: readonly ActionRow[]) => rows.map(r => r.item.id);
        const run = (action: CommandAction) => component.actionTarget.run(action, component.actionTarget.rows());

        it('registers with its pane, and leaves when destroyed', () => {
            const registry = (TestBed.inject(ExplorerToolbarSlotService) as any).registry;
            expect(registry.actionTargetFor('pane-under-test')).toBe(component.actionTarget);
            fixture.destroy();
            expect(registry.actionTargetFor('pane-under-test')).toBeNull();
        });

        it('acts on the ticked rows, else the current row, never the parent row', () => {
            expect(component.actionTarget.rows()).toEqual([]);
            current = file('c.txt');
            expect(rowsOf(component.actionTarget.rows())).toEqual(['c.txt']);
            expect(component.actionTarget.ticked(), 'the menu never takes the current row alone').toEqual([]);
            nav.setSelection([file('a.txt'), file('b.txt')]);
            expect(rowsOf(component.actionTarget.rows())).toEqual(['a.txt', 'b.txt']);
            expect(rowsOf(component.actionTarget.ticked())).toEqual(['a.txt', 'b.txt']);
        });

        it('carries the level of the folder on screen as each row\'s parent level', () => {
            (component as any).folderPermission = 'READ';
            current = file('c.txt');
            expect(component.actionTarget.rows()[0].parentPermission).toBe('READ');
        });

        it('acts on the focused folder-tree node instead of the list', () => {
            nav.setSelection([file('a.txt')]);
            const node: ActionRow = { item: item('docs/'), parentPermission: undefined };
            folderTree.focusedFolder.mockReturnValue(node);
            expect(component.actionTarget.rows()).toEqual([node]);
        });

        it('runs each action through the toolbar\'s handlers', () => {
            nav.setPrefix('a/');
            current = file('a/c.txt');
            run('rename');
            run('delete');
            run('copy');
            run('properties');

            expect(actions.rename.openDialog).toHaveBeenCalledWith({ storageDescriptor: expect.objectContaining(SD), item: current });
            expect(actions.delete.delete).toHaveBeenCalledWith(expect.objectContaining({ items: [current] }));
            expect(actions.clipboard.contents?.items).toEqual([current]);
            expect(actions.handleItemMenuClick).toHaveBeenCalledWith({ action: 'properties', storageDescriptor: expect.objectContaining(SD), item: current });
        });

        it('pastes and makes folders in the folder on screen, or the focused tree node', () => {
            nav.setPrefix('a/');
            run('paste');
            run('newFolder');
            folderTree.focusedFolder.mockReturnValue({ item: item('docs/'), parentPermission: undefined });
            run('paste');
            run('newFolder');

            expect(vi.mocked((actions.paste.paste as Mock)).mock.calls.map(a => a[0].prefix)).toEqual(['a/', 'docs/']);
            expect(vi.mocked(actions.createFolder.openCreateFolderDialog).mock.calls.map((a: any[]) => a[0].key))
                .toEqual(['a/', 'docs/']);
        });

        it('opens the upload dialog on the folder on screen or the focused tree node, and downloads and refreshes', () => {
            nav.setPrefix('a/');
            run('upload');
            expect(component.emptyFolderUploadDialogVisible).toBe(true);
            expect(component.uploadTargetPrefix).toBe('a/');
            folderTree.focusedFolder.mockReturnValue({ item: item('docs/'), parentPermission: undefined });
            run('upload');
            expect(component.uploadTargetPrefix).toBe('docs/');

            folderTree.focusedFolder.mockReturnValue(null);
            current = file('a/c.txt');
            run('download');
            expect(actions.downloadFiles.download).toHaveBeenCalledWith(expect.objectContaining(SD), [current]);

            const refresh = vi.spyOn(component, 'refresh').mockImplementation(() => undefined);
            run('refresh');
            expect(refresh).toHaveBeenCalledTimes(1);
        });

        it('writes a menu pick into the folder on screen, as the toolbar does, never the focused tree node', () => {
            nav.setPrefix('a/');
            folderTree.focusedFolder.mockReturnValue({ item: item('docs/'), parentPermission: undefined });
            component.actionTarget.run('newFolder', [], 'menu');
            component.actionTarget.run('upload', [], 'menu');
            expect(vi.mocked(actions.createFolder.openCreateFolderDialog).mock.calls.map((a: any[]) => a[0].key)).toEqual(['a/']);
            expect(component.uploadTargetPrefix).toBe('a/');
        });

        // Rows after the prefix: moving lists the folder again and replaces them.
        it('ticks every row, and opens search on the folder on screen', () => {
            nav.setPrefix('a/');
            component.rows = [file('a/a.txt'), file('a/b.txt')];
            run('selectAll');
            run('search');

            expect(component.selection.map(r => r.id)).toEqual(['a/a.txt', 'a/b.txt']);
            expect(component.searchDialogVisible).toBe(true);
            expect(component.searchScope?.prefix).toBe('a/');
        });

        it('acts on nothing while the next folder loads', () => {
            current = file('c.txt');
            expect(rowsOf(component.actionTarget.rows())).toEqual(['c.txt']);
            s3.listItems.mockReturnValue(NEVER);
            nav.setPrefix('b/');

            expect(component.actionTarget.rows()).toEqual([]);
            run('selectAll');
            expect(component.selection).toEqual([]);
        });

        it('acts on nothing while the next bucket loads', () => {
            current = file('c.txt');
            s3.listItems.mockReturnValue(NEVER);
            nav.setStorageDescriptor({ connectionId: 'c', rootId: 'other' });

            expect(component.actionTarget.rows()).toEqual([]);
        });

        it('resolves a focused tree node against the connection maximum', () => {
            nav.setStorageDescriptor({ ...SD, permission: 'READ' });
            const target = component.actionTarget;
            folderTree.focusedFolder.mockReturnValue({ item: item('docs/'), parentPermission: undefined });
            expect(target.refusal('paste', target.rows())).toBe('You have read only access to docs');
            expect(target.refusal('newFolder', target.rows())).toBe('You have read only access to docs');

            folderTree.focusedFolder.mockReturnValue({ item: { ...item('docs/'), permission: 'WRITE' }, parentPermission: 'READ' });
            expect(target.refusal('newFolder', target.rows())).toBeNull();
        });

        it('says a transfer into it lands in the folder on screen', () => {
            nav.setPrefix('photos/2024/');
            fixture.detectChanges();
            (component as any).folderPermission = 'READ';

            expect(component.actionTarget.destination()).toEqual({
                storageDescriptor: expect.objectContaining(SD),
                prefix: 'photos/2024/',
                level: 'READ',
                readOnlyReason: '',
                label: 'Work S3 · b/photos/2024/',
            });
        });

        // Zoom and Webex rows are FULL, yet the connector never takes a write.
        it('gives a connector that never writes as the reason at both destinations', () => {
            const reason = 'This Zoom connection is read-only. Make changes in Zoom itself.';
            s3.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, write: false });
            nav.setStorageDescriptor({ ...SD, connector: 'zoom' });
            nav.setPrefix('photos/2024/');
            fixture.detectChanges();
            (component as any).folderPermission = 'FULL';
            const target = component.actionTarget;

            expect(target.destination().readOnlyReason).toBe(reason);
            expect(target.refusal('newFolder', target.rows())).toBe(reason);
            folderTree.focusedFolder.mockReturnValue({ item: { ...item('docs/'), permission: 'FULL' }, parentPermission: 'FULL' });
            expect(target.refusal('newFolder', target.rows()), 'a focused tree node').toBe(reason);
            (component as any).folderPermission = 'READ';
            expect(component.locationDenyReason, 'the greyed toolbar').toBe(reason);
        });

        it('gives the archive reason inside an archive, and names its folders as the breadcrumb does', () => {
            s3.itemCapabilities.mockImplementation(row => row.id.includes('!/') ? { write: false } : {});
            nav.setPrefix('site.zip!/css/');
            fixture.detectChanges();
            (component as any).folderPermission = 'READ';
            const target = component.actionTarget;

            expect(target.refusal('paste', target.rows())).toBe(ARCHIVE_READ_ONLY);
            expect(target.destination()?.readOnlyReason).toBe(ARCHIVE_READ_ONLY);
            expect(component.locationDenyReason, 'the greyed toolbar').toBe(ARCHIVE_READ_ONLY);
            expect((component as any).placeName).toBe('site.zip › css');
            nav.setPrefix('site.zip!/');
            fixture.detectChanges();
            expect((component as any).placeName, 'the archive root').toBe('site.zip');
        });

        it('offers no destination while the next folder loads, or without a bucket', () => {
            s3.listItems.mockReturnValue(NEVER);
            nav.setPrefix('b/');
            expect(component.actionTarget.destination()).toBeNull();

            nav.setStorageDescriptor({ connectionId: 'c', rootId: null });
            expect(component.actionTarget.destination()).toBeNull();
        });

        it('refuses F2 on two rows', () => {
            nav.setSelection([file('a.txt'), file('b.txt')]);
            expect(component.actionTarget.refusal('rename', component.actionTarget.rows()))
                .toBe('Select one item to rename.');
        });

        describe('agrees with the toolbar', () => {
            function toolbar(): ExplorerActionsComponent {
                // Only its reasons are read, so no host is laid out and no key platform matters.
                return Object.assign(TestBed.runInInjectionContext(() => new ExplorerActionsComponent(new ElementRef(document.createElement('div')), TestBed.inject(NgZone), 'other', false)), {
                    caps: component.caps,
                    selectionCount: component.selection.length,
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
                folder?: PlacePermission;
                rows: ExplorerItem[];
                held?: boolean;
            }[] = [
                { what: 'one file', rows: [file('a.txt')] },
                { what: 'one file with the clipboard full', rows: [file('a.txt')], held: true },
                { what: 'two rows, one read-only', rows: [file('a.txt'), { ...file('b.txt'), permission: 'READ' }] },
                { what: 'a read-only folder on screen', folder: 'READ', rows: [{ ...file('a.txt'), permission: 'FULL' }] },
            ];

            for (const c of cases) {
                it(`for ${c.what}`, () => {
                    (component as any).folderPermission = c.folder;
                    if (c.held) {
                        actions.clipboard.set(SD, [file('z.txt')], 'copy');
                    }
                    nav.setSelection(c.rows);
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
});

describe('FileExplorerComponent initial restore', () => {
    // Module-global; a token left by an earlier suite would decide this one's restores.
    beforeEach(() => { historyState = null; });
    function setup(savedPrefix: string, urlPath: string | null) {
        const actions = {
            compare: NO_COMPARE,
            view: vi.fn(),
            downloadFile: spyObj<FileDownloaderService>('FileDownloaderService', ['download']),
            share: spyObj<ShareDialogService>('ShareDialogService', ['open']),
            filesUpload: { upload: () => { }, result$: NEVER },
            createFolder: { openCreateFolderDialog: () => { }, result$: NEVER }, openFolder$: NEVER,
            delete: { delete: () => { } },
            copyMove: { result$: NEVER },
            rename: { openDialog: () => { }, result$: NEVER },
            changes$: NEVER,
            foldersLeft$: NEVER,
            searchFolder$: NEVER,
            uploadRequest$: NEVER,
            clipboard: new ExplorerClipboardService(),
            paste: spyObj<ClipboardPasteExecutorService>('ClipboardPasteExecutorService', ['paste']),
        };
        const s3 = fakeConnector();
        s3.listItems.mockReturnValue(of({ rows: [] }));
        const state = spyObj<S3StateService>('S3StateService', ['getCurrentPrefix', 'saveCurrentPrefix']);
        state.getCurrentPrefix.mockReturnValue(savedPrefix);
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            declarations: [FileExplorerComponent, BucketSelectorStubComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                EXPLORER_PANES_TEST_PROVIDER,
                ExplorerNavStateService,
                { provide: ConnectorRegistry, useValue: fakeRegistry(s3) },
                { provide: ActionsService, useValue: actions },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: Router, useValue: routerStub() },
                { provide: ActivatedRoute, useValue: routeStub(urlPath) },
                { provide: Location, useValue: locationStub },
                { provide: S3StateService, useValue: state },
                { provide: LayoutService, useValue: { isNarrow$: of(false) } },
                { provide: SendToDriveService, useValue: sendToDriveStub },
                { provide: ImportFromDriveService, useValue: importFromDriveStub },
                { provide: FeaturesService, useValue: { isEnabled: () => false } },
                CONNECTIONS_TEST_PROVIDER,
            ],
        });
        const fixture = TestBed.createComponent(FileExplorerComponent);
        const nav = TestBed.inject(ExplorerNavStateService);
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });
        fixture.detectChanges();
        return { nav };
    }

    afterEach(() => TestBed.resetTestingModule());

    it('restores the saved prefix on init when there is no ?path', () => {
        const { nav } = setup('recordings/2026-05', null);
        expect(nav.prefix).toBe('recordings/2026-05/');
    });

    it('lets ?path take precedence over the saved prefix', () => {
        historyState = { storage: 'c:b' };
        const { nav } = setup('saved/folder', 'url/folder');
        expect(nav.prefix).toBe('url/folder/');
    });

    // The mount path needs the same scoping as the stream. Toggling to the tree-table
    // destroys this component, and a bucket switch there leaves a stale ?path in the
    // URL for the next mount to pick up — applying it would open another bucket's
    // folder and persist it as this bucket's saved location.
    it('ignores a ?path recorded for different storage and falls back to the saved prefix', () => {
        historyState = { storage: 'c:other-bucket' };
        const { nav } = setup('saved/folder', 'url/folder');
        expect(nav.prefix).toBe('saved/folder/');
    });

    // A link from another install has no recorded storage; it must still deep-link.
    it('applies a ?path that carries no recorded storage', () => {
        historyState = null;
        const { nav } = setup('saved/folder', 'url/folder');
        expect(nav.prefix).toBe('url/folder/');
    });

    it('restores the saved prefix when the bucket arrives AFTER init (no redundant root load)', () => {
        const actions = {
            compare: NO_COMPARE,
            view: vi.fn(),
            downloadFile: spyObj<FileDownloaderService>('FileDownloaderService', ['download']),
            share: spyObj<ShareDialogService>('ShareDialogService', ['open']),
            filesUpload: { upload: () => { }, result$: NEVER },
            createFolder: { openCreateFolderDialog: () => { }, result$: NEVER }, openFolder$: NEVER,
            delete: { delete: () => { } },
            copyMove: { result$: NEVER },
            rename: { openDialog: () => { }, result$: NEVER },
            changes$: NEVER,
            foldersLeft$: NEVER,
            searchFolder$: NEVER,
            uploadRequest$: NEVER,
            clipboard: new ExplorerClipboardService(),
            paste: spyObj<ClipboardPasteExecutorService>('ClipboardPasteExecutorService', ['paste']),
        };
        const s3 = fakeConnector();
        s3.listItems.mockReturnValue(of({ rows: [] }));
        const state = spyObj<S3StateService>('S3StateService', ['getCurrentPrefix', 'saveCurrentPrefix']);
        state.getCurrentPrefix.mockReturnValue('recordings/2026-05');
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            declarations: [FileExplorerComponent, BucketSelectorStubComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                EXPLORER_PANES_TEST_PROVIDER,
                ExplorerNavStateService,
                { provide: ConnectorRegistry, useValue: fakeRegistry(s3) },
                { provide: ActionsService, useValue: actions },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: Router, useValue: routerStub() },
                { provide: ActivatedRoute, useValue: routeStub() },
                { provide: Location, useValue: locationStub },
                { provide: S3StateService, useValue: state },
                { provide: LayoutService, useValue: { isNarrow$: of(false) } },
                { provide: SendToDriveService, useValue: sendToDriveStub },
                { provide: ImportFromDriveService, useValue: importFromDriveStub },
                { provide: FeaturesService, useValue: { isEnabled: () => false } },
                CONNECTIONS_TEST_PROVIDER,
            ],
        });
        const fixture = TestBed.createComponent(FileExplorerComponent);
        const nav = TestBed.inject(ExplorerNavStateService);
        fixture.detectChanges(); // ngOnInit subscribes BEFORE the descriptor exists
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' }); // bucket arrives AFTER init (the real case)
        expect(nav.prefix).toBe('recordings/2026-05/');
        expect(s3.listItems).toHaveBeenCalledWith({ connectionId: 'c', rootId: 'b' }, 'recordings/2026-05/');
        expect(s3.listItems).not.toHaveBeenCalledWith({ connectionId: 'c', rootId: 'b' }, '');
    });
});

// Mirrors S3ExplorerComponent's toolbar-slot publish/destroy contract:
// both views publish their actions the same way, so the shell can outlet
// whichever one is mounted.
describe('FileExplorerComponent restores its own pane folder', () => {
    beforeEach(() => { historyState = null; });
    afterEach(() => TestBed.resetTestingModule());

    function mount(bucketWideFolder: string, paneFolder?: string, recordedFor?: {
        connectionId: string;
        rootId: string;
    }) {
        const actions = {
            compare: NO_COMPARE,
            view: vi.fn(),
            downloadFile: spyObj<FileDownloaderService>('FileDownloaderService', ['download']),
            share: spyObj<ShareDialogService>('ShareDialogService', ['open']),
            filesUpload: { upload: () => { }, result$: NEVER },
            createFolder: { openCreateFolderDialog: () => { }, result$: NEVER }, openFolder$: NEVER,
            delete: { delete: () => { } },
            copyMove: { result$: NEVER },
            rename: { openDialog: () => { }, result$: NEVER },
            changes$: NEVER,
            foldersLeft$: NEVER,
            searchFolder$: NEVER,
            uploadRequest$: NEVER,
            clipboard: new ExplorerClipboardService(),
            paste: spyObj<ClipboardPasteExecutorService>('ClipboardPasteExecutorService', ['paste']),
        };
        const s3 = fakeConnector();
        s3.listItems.mockReturnValue(of({ rows: [] }));
        const state = spyObj<S3StateService>('S3StateService', ['getCurrentPrefix', 'saveCurrentPrefix']);
        state.getCurrentPrefix.mockReturnValue(bucketWideFolder);
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            declarations: [FileExplorerComponent, BucketSelectorStubComponent],
            imports: [SplitterModule],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                EXPLORER_PANES_TEST_PROVIDER,
                { provide: PANE_ID, useFactory: (p: ExplorerPanesService) => p.panes[0].id, deps: [ExplorerPanesService] },
                ExplorerNavStateService,
                { provide: ConnectorRegistry, useValue: fakeRegistry(s3) },
                { provide: ActionsService, useValue: actions },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: Router, useValue: routerStub() },
                { provide: ActivatedRoute, useValue: routeStub(null) },
                { provide: Location, useValue: locationStub },
                { provide: S3StateService, useValue: state },
                { provide: LayoutService, useValue: { isNarrow$: of(false) } },
                { provide: SendToDriveService, useValue: sendToDriveStub },
                { provide: ImportFromDriveService, useValue: importFromDriveStub },
                { provide: FeaturesService, useValue: { isEnabled: () => false } },
                CONNECTIONS_TEST_PROVIDER,
            ],
        });
        const panes = TestBed.inject(ExplorerPanesService);
        const paneId = panes.panes[0].id;
        panes.setDescriptor(paneId, recordedFor ?? { connectionId: 'c', rootId: 'b' });
        if (paneFolder !== undefined) {
            panes.setPrefix(paneId, paneFolder);
        }

        const fixture = TestBed.createComponent(FileExplorerComponent);
        const nav = TestBed.inject(ExplorerNavStateService);
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });
        fixture.detectChanges();
        return { nav, state, fixture };
    }

    it('reopens where its own pane was, not where another pane went', () => {
        const { nav } = mount('another-panes-folder/', 'my-folder/');

        expect(nav.prefix).toBe('my-folder/');
    });

    // Restoring is not navigating. Writing the shared folder here would let a pane
    // reopening its own memory decide where every other pane on that root reopens.
    it('does not rewrite the shared folder while restoring', () => {
        const { state } = mount('another-panes-folder/', 'my-folder/');

        expect(state.saveCurrentPrefix).not.toHaveBeenCalled();
    });

    // A pane that has never navigated has nothing of its own to prefer, so the
    // bucket's folder still decides — which is what reopens a cold start correctly.
    it('falls back to the bucket folder when its pane remembers nothing', () => {
        const { nav } = mount('saved-folder/');

        expect(nav.prefix).toBe('saved-folder/');
    });

    // The root is a folder a pane can deliberately sit in, which is why the read is
    // `??` and not `||`: an empty remembered folder still outranks the bucket's.
    it('keeps a pane at the root it remembers rather than the bucket folder', () => {
        const { nav } = mount('saved-folder/', '');

        expect(nav.prefix).toBe('');
    });

    // Recorded against one storage, read while showing another: a record must not
    // decide the folder for storage it was never taken in.
    it('ignores a folder its pane recorded for other storage', () => {
        const { nav } = mount('saved-folder/', 'stale/', { connectionId: 'c', rootId: 'other' });

        expect(nav.prefix).toBe('saved-folder/');
    });

    it('opens the folder pane at the width the pane remembers', () => {
        const { fixture } = mount('');
        const component = fixture.componentInstance;
        expect(component.panelSizes).toEqual([28, 72]);

        component.onSplitResize({ sizes: [15, 85] });

        expect(component.panelSizes).toEqual([15, 85]);

        const reopened = TestBed.createComponent(FileExplorerComponent);
        reopened.componentRef.setInput('folderPaneSize', TestBed.inject(ExplorerPanesService).panes[0].folderPaneSize);
        reopened.detectChanges();

        expect(reopened.componentInstance.panelSizes).toEqual([15, 85]);

        const splitter = reopened.debugElement.query(By.directive(Splitter)).componentInstance as Splitter;
        expect(splitter.panelSizes).toEqual([15, 85]);
    });

    it('never stores a share outside the pane', () => {
        const { fixture } = mount('');
        const component = fixture.componentInstance;

        component.onSplitResize({ sizes: [-8, 108] });
        expect(component.panelSizes.map(Math.round)).toEqual([0, 100]);

        component.onSplitResize({ sizes: [140, -40] });
        expect(component.panelSizes.map(Math.round)).toEqual([100, 0]);
    });

    // PrimeNG lays a size of 0 out as half the pane, so the reading has to come off the panel.
    it('keeps a folder pane that was dragged shut shut, and reopens it so', () => {
        const width = (f: ComponentFixture<FileExplorerComponent>) =>
            (f.nativeElement as HTMLElement).querySelector('.fe-splitter > .p-splitterpanel')!.getAttribute('style');
        const { fixture } = mount('');
        fixture.componentInstance.onSplitResize({ sizes: [0, 100] });
        fixture.detectChanges();
        expect(width(fixture)).toContain('calc(0.0001%');

        const reopened = TestBed.createComponent(FileExplorerComponent);
        reopened.componentRef.setInput('folderPaneSize', TestBed.inject(ExplorerPanesService).panes[0].folderPaneSize);
        reopened.detectChanges();
        expect(width(reopened)).toContain('calc(0.0001%');
    });
});

describe('FileExplorerComponent toolbar-slot publishing', () => {
    // Module-global; a token left by an earlier suite would decide this one's restores.
    beforeEach(() => { historyState = null; });
    afterEach(() => TestBed.resetTestingModule());

    it('publishes its actions template one microtask after view init, and clears it on destroy', async () => {
        const actions = {
            compare: NO_COMPARE,
            view: vi.fn(),
            downloadFile: spyObj<FileDownloaderService>('FileDownloaderService', ['download']),
            share: spyObj<ShareDialogService>('ShareDialogService', ['open']),
            filesUpload: { upload: () => { }, result$: NEVER },
            createFolder: { openCreateFolderDialog: () => { }, result$: NEVER }, openFolder$: NEVER,
            delete: { delete: () => { } },
            copyMove: { result$: NEVER },
            rename: { openDialog: () => { }, result$: NEVER },
            changes$: NEVER,
            foldersLeft$: NEVER,
            searchFolder$: NEVER,
            uploadRequest$: NEVER,
            clipboard: new ExplorerClipboardService(),
            paste: spyObj<ClipboardPasteExecutorService>('ClipboardPasteExecutorService', ['paste']),
        };
        const s3 = fakeConnector();
        s3.listItems.mockReturnValue(of({ rows: [] }));
        const state = spyObj<S3StateService>('S3StateService', ['getCurrentPrefix', 'saveCurrentPrefix']);
        state.getCurrentPrefix.mockReturnValue('');

        TestBed.resetTestingModule();
        await TestBed.configureTestingModule({
            declarations: [FileExplorerComponent, BucketSelectorStubComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                EXPLORER_PANES_TEST_PROVIDER,
                ExplorerNavStateService,
                { provide: ConnectorRegistry, useValue: fakeRegistry(s3) },
                { provide: ActionsService, useValue: actions },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: Router, useValue: routerStub() },
                { provide: ActivatedRoute, useValue: routeStub() },
                { provide: Location, useValue: locationStub },
                { provide: S3StateService, useValue: state },
                { provide: LayoutService, useValue: { isNarrow$: of(false) } },
                { provide: SendToDriveService, useValue: sendToDriveStub },
                { provide: ImportFromDriveService, useValue: importFromDriveStub },
                { provide: FeaturesService, useValue: { isEnabled: () => false } },
                CONNECTIONS_TEST_PROVIDER,
            ],
        }).compileComponents();

        const toolbarSlot = TestBed.inject(ExplorerToolbarSlotService);
        const setTemplateSpy = vi.spyOn(toolbarSlot, 'setTemplate');

        const fixture = TestBed.createComponent(FileExplorerComponent);
        fixture.detectChanges(); // ngOnInit + ngAfterViewInit

        // Not yet: publishing is deferred a microtask past ngAfterViewInit so it
        // never mutates toolbarTemplate mid change-detection pass (see the
        // ExpressionChangedAfterItHasBeenCheckedError comment on the method).
        expect(setTemplateSpy).not.toHaveBeenCalled();

        await Promise.resolve();

        expect(setTemplateSpy).toHaveBeenCalledTimes(1);
        expect(vi.mocked(setTemplateSpy).mock.lastCall[0]).not.toBeNull();

        fixture.destroy();

        expect(setTemplateSpy).toHaveBeenCalledTimes(2);
        expect(setTemplateSpy).toHaveBeenCalledWith(null);
    });
});

// Renders the REAL file list and p-table: the table keeps a selection model of its
// own, so the stubbed harness above cannot see whether the nav-state clearing on
// navigation actually reaches it.
describe('FileExplorerComponent selection across navigation', () => {
    // The splitter stamps its panels here, so app-folder-tree renders — and an
    // unknown element would take its bindings as DOM properties, not inputs.
    @Component({
        selector: 'app-folder-tree', template: '',
        standalone: false,
        changeDetection: ChangeDetectionStrategy.Eager,
    })
    class FolderTreeStubComponent {
        @Input()
        storageDescriptor: unknown;
        @Input()
        folderId = '';
        @Input()
        cutPaths: unknown;
        @Output()
        folderResolved = new EventEmitter<{
            folderId: string;
            permission?: PlacePermission;
        }>();
    }

    let fixture: ComponentFixture<FileExplorerComponent>;
    let component: FileExplorerComponent;
    let nav: ExplorerNavStateService;
    let s3: MockedObject<Connector>;
    let renamed$: Subject<any>;
    let created$: Subject<any>;
    let changes$: Subject<ExplorerChange>;

    beforeEach(async () => {
        historyState = null;
        renamed$ = new Subject();
        created$ = new Subject();
        changes$ = new Subject();
        const actions = {
            compare: NO_COMPARE,
            view: vi.fn(),
            downloadFile: spyObj<FileDownloaderService>('FileDownloaderService', ['download']),
            share: spyObj<ShareDialogService>('ShareDialogService', ['open']),
            filesUpload: { upload: () => { }, result$: NEVER },
            createFolder: { openCreateFolderDialog: () => { }, result$: created$ }, openFolder$: NEVER,
            delete: { delete: () => { } },
            copyMove: { result$: NEVER },
            rename: { openDialog: () => { }, result$: renamed$ },
            changes$: changes$,
            foldersLeft$: NEVER,
            searchFolder$: NEVER,
            uploadRequest$: NEVER,
            clipboard: new ExplorerClipboardService(),
            paste: spyObj<ClipboardPasteExecutorService>('ClipboardPasteExecutorService', ['paste']),
        };
        s3 = fakeConnector();
        s3.listItems.mockReturnValue(of({ rows: [] }));
        const state = spyObj<S3StateService>('S3StateService', ['getCurrentPrefix', 'saveCurrentPrefix']);
        state.getCurrentPrefix.mockReturnValue('');

        TestBed.resetTestingModule();
        await TestBed.configureTestingModule({
            declarations: [FileExplorerComponent, BucketSelectorStubComponent, FileListComponent, FolderTreeStubComponent,
                FileDropAreaDirective, CurrentRowDirective],
            imports: [TableModule, SplitterModule, NgxFilesizeModule, RowCheckboxComponent, AllRowsCheckboxComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                TOOLBAR_SLOT_TEST_PROVIDER,
                EXPLORER_PANES_TEST_PROVIDER,
                ExplorerNavStateService,
                { provide: ConnectorRegistry, useValue: fakeRegistry(s3) },
                { provide: ActionsService, useValue: actions },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: spyObj<ConfirmationService>('ConfirmationService', ['confirm']) },
                { provide: Router, useValue: routerStub() },
                { provide: ActivatedRoute, useValue: routeStub() },
                { provide: Location, useValue: locationStub },
                { provide: S3StateService, useValue: state },
                { provide: LayoutService, useValue: { isNarrow$: of(false), config: { colorScheme: 'light' } } },
                { provide: SendToDriveService, useValue: sendToDriveStub },
                { provide: ImportFromDriveService, useValue: importFromDriveStub },
                { provide: FeaturesService, useValue: { isEnabled: () => false } },
                CONNECTIONS_TEST_PROVIDER,
                { provide: AppMessagesService, useValue: spyObj<AppMessagesService>('AppMessagesService', ['showWarn', 'showError', 'showInfo', 'showSuccess']) },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort']) },
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(FileExplorerComponent);
        component = fixture.componentInstance;
        nav = TestBed.inject(ExplorerNavStateService);
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b' });
        fixture.detectChanges();
        // The virtual scroller renders zero rows at scrollHeight 'flex' in a bare
        // fixture (see file-list.component.spec.ts); a px height must be in place
        // before the first rows arrive.
        const fileList = fixture.debugElement.query(By.directive(FileListComponent))
            .componentInstance as FileListComponent;
        fileList.scrollHeight = '400px';
        fixture.detectChanges();
    });

    afterEach(() => TestBed.resetTestingModule());

    function tickCheckbox(name: string): void {
        const box = fixture.nativeElement.querySelector(`[data-testid="file-row-${name}"] .p-checkbox-input`) as HTMLElement;
        box.click();
        fixture.detectChanges();
    }

    it('starts an empty selection in the folder navigated into', () => {
        s3.listItems.mockReturnValue(items('out/', 'x.txt', 'y.txt'));
        component.refresh();
        fixture.detectChanges();

        tickCheckbox('x.txt');
        tickCheckbox('y.txt');
        expect(nav.selection.map(r => r.id)).toEqual(['x.txt', 'y.txt']);

        // Into out/, which already holds the pasted copies.
        s3.listItems.mockReturnValue(items('out/.placeholder', 'out/x.txt', 'out/y.txt'));
        const outRow = fixture.nativeElement.querySelector('[data-testid="file-row-out"]') as HTMLElement;
        outRow.dispatchEvent(new MouseEvent('dblclick'));
        fixture.detectChanges();

        tickCheckbox('x.txt');

        expect(nav.selection.map(r => r.id)).toEqual(['out/x.txt']);
    });

    // The output exists on the tree and the handler exists on the pane; only rendering
    // the two together proves the template actually joins them. strictTemplates cannot:
    // an unbound output name reads as a DOM event listener, which is never an error.
    it('gates the location on the level the folder tree reveals', () => {
        const tree = fixture.debugElement.query(By.directive(FolderTreeStubComponent))
            .componentInstance as FolderTreeStubComponent;
        nav.setPrefix('invoices/');
        fixture.detectChanges();

        tree.folderResolved.emit({ folderId: 'invoices/', permission: 'READ' });

        expect(component.canWriteHere).toBe(false);
    });

    // Same trap as the toolbar wiring: a binding onto an input that no longer exists is
    // not a build error, so only rendering the two together proves the pair arrives.
    it('hands the file list the reason and both levels the gate derives from', () => {
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'FULL' });
        component.onFolderTreeSelect({ folderId: 'invoices/', permission: 'READ' });
        fixture.detectChanges();

        const fileList = fixture.debugElement.query(By.directive(FileListComponent))
            .componentInstance as FileListComponent;

        expect(fileList.canWriteHere).toBe(false);
        expect(fileList.denyReason).toBe('You have read only access to invoices');
        expect(fileList.connectionPermission, 'drop-area fallback').toBe('FULL');
        // Without this the empty-folder drop row resolves the connection maximum and
        // accepts an upload the toolbar beside it refuses.
        expect(fileList.folderPermission, 'empty-row drop level').toBe('READ');
    });

    describe('current row', () => {
        const sd = { connectionId: 'c', rootId: 'b' };
        let fileList: FileListComponent;

        beforeEach(() => {
            s3.listItems.mockReturnValue(items('x.txt', 'y.txt', 'z.txt'));
            component.refresh();
            fixture.detectChanges();
            fileList = fixture.debugElement.query(By.directive(FileListComponent)).componentInstance;
            const table: HTMLElement = fixture.nativeElement.querySelector('table[data-keyboard-list]');
            table.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
            fixture.detectChanges();
            expect(fileList.cursor!.model.current).toBe('y.txt');
        });

        it('follows a rename', () => {
            changes$.next({ storage: sd, parentId: '', entryIsFolder: false, entry: { row: item('y.txt'), gone: true } });
            changes$.next({ storage: sd, parentId: '', entryIsFolder: false, entry: { row: item('zz.txt') } });
            renamed$.next({ storage: sd, item: item('y.txt'), newId: 'zz.txt', complete: true });
            fixture.detectChanges();

            expect(fileList.cursor!.model.current).toBe('zz.txt');
        });

        it('moves to a new folder', () => {
            changes$.next({ storage: sd, parentId: '', entryIsFolder: true, entry: { row: item('new/') } });
            created$.next({ key: 'new/', storage: sd });
            fixture.detectChanges();

            expect(fileList.cursor!.model.current).toBe('new/');
        });
    });

    it('dims a row the clipboard holds as a cut', () => {
        s3.listItems.mockReturnValue(items('x.txt', 'y.txt'));
        component.refresh();
        fixture.detectChanges();

        const clipboard = (TestBed.inject(ActionsService) as any).clipboard as ExplorerClipboardService;
        clipboard.set({ connectionId: 'c', rootId: 'b' }, [file('x.txt')], 'move');
        fixture.detectChanges();

        const row = fixture.nativeElement.querySelector('[data-testid="file-row-x.txt"]');
        expect(row.classList).toContain('is-cut');
        // The class alone would pass with the list's stylesheet never registered.
        expect(getComputedStyle(row).opacity).toBe('0.55');
        const other = fixture.nativeElement.querySelector('[data-testid="file-row-y.txt"]');
        expect(other.classList).not.toContain('is-cut');
        expect(getComputedStyle(other).opacity).toBe('1');
    });

    /** A drag carrying one of our own rows, as the source pane publishes it. */
    function dropOf(item: ExplorerItem): DragEvent {
        const dataTransfer = new DataTransfer();
        dataTransfer.setData(EXPLORER_DRAG_TYPE, JSON.stringify({ source: { connectionId: 'c', rootId: 'b' }, items: [item] }));
        return new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true });
    }

    /** The drop surface: the table fills the pane, so the space below the rows is its. */
    function fileListSurface(): HTMLElement {
        return fixture.nativeElement.querySelector('[data-testid="file-list"]') as HTMLElement;
    }

    it('lands a drop on the space below the rows in the folder on screen', () => {
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'FULL' });
        component.onFolderTreeSelect({ folderId: 'invoices/', permission: 'FULL' });
        fixture.detectChanges();
        const copyMove = vi.spyOn(component, 'onCopyMoveDrop').mockImplementation(() => undefined);

        fileListSurface().dispatchEvent(dropOf(file('src/a.txt')));

        expect(copyMove).toHaveBeenCalledWith(expect.objectContaining({ targetKey: 'invoices/' }));
    });

    it('refuses a drop on that space when the folder is read-only', () => {
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'FULL' });
        component.onFolderTreeSelect({ folderId: 'invoices/', permission: 'READ' });
        fixture.detectChanges();
        const copyMove = vi.spyOn(component, 'onCopyMoveDrop').mockImplementation(() => undefined);

        fileListSurface().dispatchEvent(dropOf(file('src/a.txt')));

        expect(copyMove).not.toHaveBeenCalled();
    });

    // Until the chain arrives, the guard against moving a folder into itself has
    // nothing truthful to read, so the surface must refuse rather than guess.
    it('ignores an in-app drop while the folder chain is still resolving', () => {
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'FULL' });
        s3.listItems.mockReturnValue(items('a/'));
        component.refresh();
        fixture.detectChanges();
        s3.ancestors.mockReturnValue(new Subject<ExplorerItem[]>());
        fixture.nativeElement.querySelector('[data-testid="file-row-a"]')
            .dispatchEvent(new MouseEvent('dblclick'));
        fixture.detectChanges();
        const copyMove = vi.spyOn(component, 'onCopyMoveDrop').mockImplementation(() => undefined);

        fileListSurface().dispatchEvent(dropOf(file('elsewhere/x.txt')));

        expect(component.currentAncestorIds, 'the chain it left').toEqual([]);
        expect(copyMove).not.toHaveBeenCalled();
    });

    // The `...` row stands for the folder above, so a drop on it belongs there.
    it('lands a drop on the parent row in the folder above', () => {
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'FULL' });
        s3.listItems.mockReturnValue(items('a/'));
        component.refresh();
        fixture.detectChanges();
        // The listing the next folder will answer with, set before the dblclick that
        // asks for it.
        s3.listItems.mockReturnValue(items('a/b/'));
        fixture.nativeElement.querySelector('[data-testid="file-row-a"]')
            .dispatchEvent(new MouseEvent('dblclick'));
        fixture.detectChanges();
        fixture.nativeElement.querySelector('[data-testid="file-row-b"]')
            .dispatchEvent(new MouseEvent('dblclick'));
        fixture.detectChanges();
        expect(component.parentFolderId, 'the folder above').toBe('a/');
        const copyMove = vi.spyOn(component, 'onCopyMoveDrop').mockImplementation(() => undefined);

        fixture.nativeElement.querySelector('[data-testid="file-list-parent"]')
            .dispatchEvent(dropOf(file('a/b/x.txt')));

        expect(copyMove).toHaveBeenCalledWith(expect.objectContaining({ targetKey: 'a/' }));
    });

    // The row is inside the surface, so without the directive's stopPropagation the
    // same drop would land twice — once in the row's folder, once in the pane's.
    it('leaves a drop on a folder row to that row', () => {
        nav.setStorageDescriptor({ connectionId: 'c', rootId: 'b', permission: 'FULL' });
        s3.listItems.mockReturnValue(items('out/'));
        component.refresh();
        fixture.detectChanges();
        const copyMove = vi.spyOn(component, 'onCopyMoveDrop').mockImplementation(() => undefined);

        fixture.nativeElement.querySelector('[data-testid="file-row-out"]')
            .dispatchEvent(dropOf(file('a.txt')));

        expect(copyMove).toHaveBeenCalledTimes(1);
        expect(copyMove).toHaveBeenCalledWith(expect.objectContaining({ targetKey: 'out/' }));
    });
});
