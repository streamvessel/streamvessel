import type { MockedObject } from 'vitest';
import { ComponentFixture, fakeAsync, flush, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import { NgZone, NO_ERRORS_SCHEMA } from '@angular/core';
import { MessageService } from 'primeng/api';
import { TreeModule } from 'primeng/tree';
import { ExpandNameOnHoverDirective } from '../../../../common/directives/expand-name-on-hover.directive';
import { ChevronDownIcon } from 'primeng/icons/chevrondown';
import { ChevronRightIcon } from 'primeng/icons/chevronright';
import { of, Subject, throwError } from 'rxjs';
import { FolderTreeComponent } from './folder-tree.component';
import { EntryIconComponent } from '../../../common/entry-icon/entry-icon.component';
import { ConnectorRegistry } from '../../../connectors/connector-registry.service';
import { Connector, FolderListing, PageOptions } from '../../../connectors/connector';
import { fakeConnector } from '../../../connectors/testing/fake-connector';
import { ConnectionScope, toAbsoluteKey, toRelativeKey } from '../../../common/connection-scope';
import { CutPaths } from '../../../common/cut-paths';
import { ExplorerItem, parentOf } from '../../../common/explorer-item';
import { ExplorerChange, FoldersLeft } from '../../../common/explorer-change';
import { ActionsService } from '../../../file-actions/actions.service';
import { fakeRegistry } from '../../../connectors/testing/fake-registry';
import { RowActionRevealDirective } from '../../../../common/directives/row-action-reveal.directive';
import { By } from '@angular/platform-browser';
import { FileDropAreaDirective } from '../../../../common/directives/file-drop-area/file-drop-area.directive';
import { DragShieldDirective } from '../../../../common/directives/file-drop-area/drag-shield.directive';
import { hideDropBadge } from '../../../../common/directives/file-drop-area/drop-badge';
import { passesDuring, typedDragEvent } from '../../../../common/directives/file-drop-area/testing/drag-events';
import { LayoutService } from '../../../../../layout/service/app.layout.service';
import { PlacePermission } from '../../../common/access-level';
import { spyObj } from '../../../../../../testing/spy-obj';

const SD: ConnectionScope = { connectionId: 'c', rootId: 'b' };

describe('FolderTreeComponent', () => {
    let fixture: ComponentFixture<FolderTreeComponent>;
    let component: FolderTreeComponent;
    let s3: MockedObject<Connector>;
    let messages: MockedObject<MessageService>;
    let changes$: Subject<ExplorerChange>;
    let foldersLeft$: Subject<FoldersLeft>;

    /** The removals have ended, and these are the folders they left. */
    function removalsEnded(...folderIds: string[]): void {
        foldersLeft$.next({ storage: SD, folderIds });
    }

    function listCalls(parentId: string): number {
        return vi.mocked(s3.listItems).mock.calls.filter(args => args[1] === parentId).length;
    }

    /** A folder that appeared in `parentId`, as a producer describes it. */
    function added(parentId: string, row: ExplorerItem): void {
        changes$.next({ storage: SD, parentId, entryIsFolder: true, entry: { row } });
    }

    function folderItem(sd: ConnectionScope, id: string): ExplorerItem {
        return {
            id,
            parentId: parentOf(id),
            name: id.replace(/\/$/, '').split('/').pop()!,
            displayPath: toRelativeKey(sd, id),
            isFolder: true,
            extension: '',
        };
    }

    /** listItems' shape. Only the root's listing is plain, so only it can carry a folderPermission. */
    function listing(rows: ExplorerItem[], folderPermission?: PlacePermission | null): FolderListing {
        return folderPermission === undefined ? { rows } : { rows, folderPermission };
    }

    /** Maps an absolute folder id to the child folder ids listItems returns for it. */
    function stubFolders(byId: Record<string, string[]>): void {
        s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => of(listing((byId[parentId] ?? []).map(id => folderItem(sd, id)))));
    }

    /** Drives the real @Input contract, so Angular runs ngOnChanges as it would live. */
    function setInputs(sd: ConnectionScope | null, folderId = ''): void {
        fixture.componentRef.setInput('storageDescriptor', sd);
        fixture.componentRef.setInput('folderId', folderId);
        fixture.detectChanges();
    }

    function rootListCalls(): number {
        return vi.mocked(s3.listItems).mock.calls.filter(args => args[1] === '').length;
    }

    /** The root's child with this id — where every tree assertion starts. */
    function childNode(id: string) {
        return component.nodes[0].children!.find(c => c.data!.id === id)!;
    }

    /** Expands a node and returns what it asked the parent to open. */
    function expandTo(node: {
        expanded?: boolean;
    }): {
        folderId: string;
        permission?: PlacePermission;
    }[] {
        const emitted: {
            folderId: string;
            permission?: PlacePermission;
        }[] = [];
        component.selectFolder.subscribe(selection => emitted.push(selection));
        node.expanded = true; // PrimeNG sets this before it emits onNodeExpand
        void component.onExpand({ node } as any);
        flush();
        return emitted;
    }

    /** Expands a node and returns the folder ids it asked the parent to open. */
    function expand(node: {
        expanded?: boolean;
    }): string[] {
        return expandTo(node).map(selection => selection.folderId);
    }

    beforeEach(async () => {
        s3 = fakeConnector();
        messages = spyObj<MessageService>('MessageService', ['add']);
        changes$ = new Subject<ExplorerChange>();
        foldersLeft$ = new Subject<FoldersLeft>();
        await TestBed.configureTestingModule({
            schemas: [NO_ERRORS_SCHEMA],
            declarations: [FolderTreeComponent, EntryIconComponent, RowActionRevealDirective,
                FileDropAreaDirective, ExpandNameOnHoverDirective],
            imports: [TreeModule, ChevronDownIcon, ChevronRightIcon, DragShieldDirective],
            providers: [
                { provide: ConnectorRegistry, useValue: fakeRegistry(s3) },
                { provide: MessageService, useValue: messages },
                { provide: ActionsService, useValue: { changes$, foldersLeft$ } },
                { provide: LayoutService, useValue: { config: { colorScheme: 'light' } } },
            ],
        }).compileComponents();
        fixture = TestBed.createComponent(FolderTreeComponent);
        component = fixture.componentInstance;
        // The tree scrolls virtually and draws only the rows that fit, so it needs a height,
        // as the splitter panel gives it.
        (fixture.nativeElement as HTMLElement).style.height = '600px';
    });

    // A spec that starts a drag leaves its source as page state until the window hears a dragend.
    afterEach(() => window.dispatchEvent(new Event('dragend')));

    it('names the node that has keyboard focus, with the level of the folder it sits in', fakeAsync(() => {
        s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => of(parentId === '' ? listing([{ ...folderItem(sd, 'team/'), permission: 'FULL' as PlacePermission }], 'READ')
            : listing([])));
        setInputs(SD);
        flush();
        fixture.detectChanges();
        document.body.appendChild(fixture.nativeElement);

        expect(component.focusedFolder()).toBeNull();
        (fixture.nativeElement as HTMLElement).querySelector('[data-testid="folder-node-team"]')!
            .closest<HTMLElement>('[role="treeitem"]')!.focus();

        expect(component.focusedFolder()).toEqual({
            item: expect.objectContaining({ id: 'team/', isFolder: true, permission: 'FULL' }),
            parentPermission: 'READ',
        });
        (fixture.nativeElement as HTMLElement).remove();
    }));

    // The tree was a bare "tree" to a screen reader.
    it('names the tree after the storage it shows', fakeAsync(() => {
        stubFolders({ '': [] });
        setInputs(SD);
        flush();
        fixture.detectChanges();

        const tree = (fixture.nativeElement as HTMLElement).querySelector('[role="tree"]');
        expect(tree?.getAttribute('aria-label')).toBe('Folders in b');
    }));

    // PrimeNG's tree node cancels every dragstart that reaches it while its own node dragging is
    // off, and the browser then abandons the drag.
    it('lets a folder node start a drag that PrimeNG\'s tree node does not cancel', fakeAsync(() => {
        stubFolders({ '': ['a/'], 'a/': [] });
        setInputs(SD, '');
        flush();
        fixture.detectChanges();
        const node = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('[data-testid="folder-node-a"]')!;
        const dragstart = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });

        node.dispatchEvent(dragstart);

        expect(dragstart.defaultPrevented, 'the drag was cancelled').toBe(false);
        expect(dragstart.dataTransfer!.types.length, 'the drag carries the folder').toBeGreaterThan(0);
    }));

    // A folder of 300 subfolders drew 300 rows. The scroller draws what fits and the
    // rows listed into a node in place still arrive, which PrimeNG alone would not redraw.
    it('draws only the folders that fit, and the ones listed into an open node', fakeAsync(() => {
        const many = Array.from({ length: 300 }, (_, i) => `many/f-${String(i).padStart(3, '0')}/`);
        stubFolders({ '': ['many/'], 'many/': many });
        setInputs(SD, 'many/');
        flush();
        fixture.detectChanges();
        flush();
        fixture.detectChanges();

        const host = fixture.nativeElement as HTMLElement;
        expect(host.querySelector('[data-testid="folder-node-many/f-000"]'), 'the children the reveal listed into the open node').not.toBeNull();
        expect(host.querySelectorAll('.p-tree-node').length).toBeLessThan(80);
    }));

    // A name cut by the column shows the rest of itself, in place, on hover.
    it('shows a cut folder name whole over its own row on hover', fakeAsync(() => {
        stubFolders({ '': ['customer-uploads-international-partners-2026-q3/'] });
        setInputs(SD);
        flush();
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        host.style.width = '160px';
        document.body.appendChild(host);
        const label = host.querySelector('[data-testid="folder-node-customer-uploads-international-partners-2026-q3"] .folder-node-name') as HTMLElement;

        label.dispatchEvent(new MouseEvent('mouseenter'));

        const copy = document.querySelector('.sv-expanded-name') as HTMLElement;
        expect(copy?.textContent).toBe('customer-uploads-international-partners-2026-q3');
        label.dispatchEvent(new MouseEvent('mouseleave'));
        expect(document.querySelector('.sv-expanded-name')).toBeNull();
        host.remove();
    }));

    // The same gap as in the tree-table: PrimeNG's tree toggler is an icon with no name.
    it('says what each toggler does', fakeAsync(() => {
        stubFolders({ '': ['recordings/'] });
        setInputs(SD);
        flush();
        fixture.detectChanges();

        const togglers = () => Array.from((fixture.nativeElement as HTMLElement)
            .querySelectorAll<HTMLElement>('.p-tree-node-toggle-button')).map(t => t.textContent?.trim());
        expect(togglers()).toEqual(['Collapse', 'Expand']);
    }));

    it('builds a bucket root with lazily-loaded folder children', fakeAsync(() => {
        stubFolders({ '': ['recordings/'] });
        setInputs(SD);
        flush();
        expect(component.nodes.length).toBe(1);
        expect(component.nodes[0].label).toBe('b');
        expect(component.nodes[0].children![0].label).toBe('recordings');
        expect(component.nodes[0].children![0].data!.id).toBe('recordings/');
    }));

    it('asks the connector for folders only below the root', fakeAsync(() => {
        stubFolders({ '': ['recordings/'] });
        setInputs(SD);
        flush();
        expand(childNode('recordings/'));

        const optsFor = (id: string) => vi.mocked(s3.listItems).mock.calls.find(args => args[1] === id)![2];
        expect(optsFor('')).toBeUndefined();
        expect(optsFor('recordings/')).toEqual({ foldersOnly: true });
    }));

    // A scoped descriptor: an unscoped one roots the chain at '', which would pass
    // even if the chain were anchored somewhere other than the scope root.
    describe('ancestor chains', () => {

        const scoped: ConnectionScope = { ...SD, rootPrefix: 'team/docs/' };

        it('gives the root node its own chain', fakeAsync(() => {
            stubFolders({ 'team/docs/': [] });
            setInputs(scoped, toAbsoluteKey(scoped, ''));
            flush();

            expect(component.nodes[0].data!.ancestorIds).toEqual(['team/docs/']);
        }));

        it('appends each level to its parent chain', fakeAsync(() => {
            stubFolders({
                'team/docs/': ['team/docs/reports/'],
                'team/docs/reports/': ['team/docs/reports/q3/'],
            });
            setInputs(scoped, 'team/docs/reports/q3/');
            flush();

            const reports = component.nodes[0].children![0];
            expect(reports.data!.ancestorIds).toEqual(['team/docs/', 'team/docs/reports/']);
            // Two levels: appending to the PARENT's id rather than its chain passes
            // the one-level case above and fails only here.
            expect(reports.children![0].data!.ancestorIds)
                .toEqual(['team/docs/', 'team/docs/reports/', 'team/docs/reports/q3/']);
        }));
    });

    describe('node icons', () => {

        function nodeIcons(): HTMLElement {
            return fixture.nativeElement as HTMLElement;
        }

        it('marks an unscoped root as the bucket and its children as folders', fakeAsync(() => {
            stubFolders({ '': ['recordings/'] });
            setInputs(SD);
            flush();
            fixture.detectChanges();

            const root = nodeIcons().querySelector('[data-testid="folder-node-root"]')!;
            expect(root.querySelector('[data-testid="bucket-icon"]')).toBeTruthy();
            expect(root.querySelector('[data-testid="folder-icon"]')).toBeNull();

            const child = nodeIcons().querySelector('[data-testid="folder-node-recordings"]')!;
            expect(child.querySelector('app-entry-icon svg')).toBeTruthy();
        }));

        // A scoped connection roots the tree at rootPrefix, which is a folder — the
        // bucket is a separate breadcrumb segment, not this node.
        it('marks a scoped root as a folder, not the bucket', fakeAsync(() => {
            stubFolders({ 'team/docs/': [] });
            setInputs({ ...SD, rootPrefix: 'team/docs' });
            flush();
            fixture.detectChanges();

            const root = nodeIcons().querySelector('[data-testid="folder-node-root"]')!;
            expect(root.querySelector('[data-testid="bucket-icon"]')).toBeNull();
            expect(root.querySelector('[data-testid="folder-icon"]')).toBeTruthy();
        }));
    });

    it('emits the selected node id on select', () => {
        const emitted: any[] = [];
        component.selectFolder.subscribe(selection => emitted.push(selection));
        component.onSelect({ node: { data: { id: 'recordings/' } } } as any);
        expect(emitted).toEqual([{ folderId: 'recordings/', permission: undefined }]);
    });

    // The pane has no other way to learn the level of the folder it is showing: the
    // descriptor carries the connection maximum, and the row for this folder lives here.
    it('emits the selected node permission alongside its id', () => {
        const emitted: any[] = [];
        component.selectFolder.subscribe(selection => emitted.push(selection));
        component.onSelect({ node: { data: { id: 'invoices/', permission: 'READ' } } } as any);
        expect(emitted).toEqual([{ folderId: 'invoices/', permission: 'READ' }]);
    });

    it('opens a folder kebab without navigating', () => {
        const menuItems: ExplorerItem[] = [];
        const navigated: any[] = [];
        component.itemMenu.subscribe(event => menuItems.push(event.item));
        component.selectFolder.subscribe(selection => navigated.push(selection));
        const event = new MouseEvent('click', { bubbles: true });
        const stop = vi.spyOn(event, 'stopPropagation').mockImplementation(() => undefined);

        component.onKebab(event, { data: { id: 'recordings/', displayPath: 'recordings/', name: 'recordings' } } as any);

        expect(menuItems.map(item => item.id)).toEqual(['recordings/']);
        expect(navigated).toEqual([]);
        expect(stop).toHaveBeenCalled();
    });

    // A FULL grant folder under a READ root: the root's own level must reach the menu, or
    // an unknown parent reads as the connection maximum and offers a rename the server refuses.
    it('hands the menu the level held in the folder a node sits in, the root included', fakeAsync(() => {
        s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => of(parentId === '' ? listing([{ ...folderItem(sd, 'team/'), permission: 'FULL' as PlacePermission }], 'READ')
            : listing(parentId === 'team/' ? [folderItem(sd, 'team/sub/')] : [])));
        setInputs(SD);
        flush();
        expand(childNode('team/'));
        const seen: (PlacePermission | undefined)[] = [];
        component.itemMenu.subscribe(event => seen.push(event.parentPermission));

        const sub = childNode('team/').children!.find(child => child.data!.id === 'team/sub/')!;
        component.onKebab(new MouseEvent('click'), sub);
        component.onKebab(new MouseEvent('click'), childNode('team/'));

        expect(seen).toEqual(['FULL', 'READ']);
    }));

    it('reads a browse-only root as NONE', fakeAsync(() => {
        s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => of(listing(parentId === '' ? [folderItem(sd, 'team/')] : [], null)));
        setInputs(SD);
        flush();
        const seen: (PlacePermission | undefined)[] = [];
        component.itemMenu.subscribe(event => seen.push(event.parentPermission));

        component.onKebab(new MouseEvent('click'), childNode('team/'));

        expect(seen).toEqual(['NONE']);
    }));

    it('leaves the root unknown where its listing reports no level', fakeAsync(() => {
        stubFolders({ '': ['team/'] });
        setInputs(SD);
        flush();
        const seen: (PlacePermission | undefined)[] = [];
        component.itemMenu.subscribe(event => seen.push(event.parentPermission));

        component.onKebab(new MouseEvent('click'), childNode('team/'));

        expect(seen).toEqual([undefined]);
    }));

    it('marks the kebab button with data-no-row-drag so trackpad jitter does not start a row drag', fakeAsync(() => {
        stubFolders({ '': ['recordings/'] });
        setInputs(SD);
        flush();

        const kebab = fixture.nativeElement.querySelector('[data-testid="folder-row-menu-root"]');
        expect(kebab).toBeTruthy();
        expect(kebab.hasAttribute('data-no-row-drag')).toBe(true);
    }));

    // A folder node is a drag SOURCE, not only a destination. With no descriptor the
    // payload carries no source and every drop refuses it.
    it('starts a drag that carries the storage the node belongs to', fakeAsync(() => {
        stubFolders({ '': ['recordings/'] });
        setInputs(SD);
        flush();
        fixture.detectChanges();

        const node = fixture.debugElement.queryAll(By.directive(FileDropAreaDirective))
            .find(de => (de.nativeElement as HTMLElement).dataset['testid'] === 'folder-node-recordings');
        expect(node, 'the folder node must have rendered with the directive').toBeTruthy();
        const setData = vi.fn();

        node.injector.get(FileDropAreaDirective)
            .onNodeDragStart({ dataTransfer: { setData, effectAllowed: '' }, stopPropagation: () => { } } as any);

        const payload = JSON.parse(vi.mocked(setData).mock.lastCall[1]);
        // Proves the right node's directive was picked; without it a wrong-node
        // failure would read as a missing descriptor.
        expect(payload.items.map((i: ExplorerItem) => i.id)).toEqual(['recordings/']);
        expect(payload.source).toEqual(SD);
    }));

    // p-tree hears drags in the zone on each node's content div, around the label's drop area.
    describe('a drag over a node', () => {
        function nodeContent(): HTMLElement {
            return (fixture.nativeElement as HTMLElement).querySelector('[data-testid="folder-node-recordings"]')!
                .closest<HTMLElement>('.p-tree-node-content')!;
        }

        /** Drags OS files across the target and counts the passes it cost; dragover repeats. */
        function passesFor(target: Node): {
            passes: number;
            over: DragEvent;
        } {
            const over = typedDragEvent('dragover', ['Files']);
            const passes = passesDuring(TestBed.inject(NgZone), () => {
                target.dispatchEvent(typedDragEvent('dragenter', ['Files']));
                target.dispatchEvent(over);
                target.dispatchEvent(typedDragEvent('dragover', ['Files']));
                target.dispatchEvent(typedDragEvent('dragleave', ['Files']));
            });
            return { passes, over };
        }

        beforeEach(fakeAsync(() => {
            // The drag source is page state, cleared by a dragend on the window. A spec that
            // called onNodeDragStart and never ended the drag leaves one set, and a source from
            // another connection turns these drags into copies; which spec ran last is random.
            window.dispatchEvent(new Event('dragend'));
            stubFolders({ '': ['recordings/'] });
            setInputs(SD);
            flush();
            fixture.detectChanges();
        }));

        afterEach(() => hideDropBadge());

        it('runs no change detection over the toggler', () => {
            const toggler = nodeContent().querySelector('.p-tree-node-toggle-button')!;
            expect(toggler, 'the node must have rendered its toggler').toBeTruthy();

            const { passes, over } = passesFor(toggler);

            expect(passes).toBe(0);
            // Not a drop target, as before: nothing claims the drop there.
            expect(over.defaultPrevented).toBe(false);
        });

        it('runs no change detection over the indent', () => {
            expect(passesFor(nodeContent()).passes).toBe(0);
        });

        it('still lets the drop area over the label claim the drag', () => {
            const label = nodeContent().querySelector('.folder-node-name')!;

            const { passes, over } = passesFor(label);

            expect(passes).toBe(0);
            expect(over.defaultPrevented).toBe(true);
            expect(over.dataTransfer!.dropEffect).toBe('move');
        });

        it('lets a drag aimed at the label\'s text through to the drop area', () => {
            const text = nodeContent().querySelector('.folder-node-name')!.firstChild!;
            expect(text.nodeType, 'the label must hold a text node').toBe(Node.TEXT_NODE);

            const { passes, over } = passesFor(text);

            expect(passes).toBe(0);
            expect(over.defaultPrevented).toBe(true);
        });
    });

    it('expands and selects down to the bound folder', fakeAsync(() => {
        stubFolders({ '': ['reports/'], 'reports/': ['reports/2026/'] });
        setInputs(SD, 'reports/2026/');
        flush();

        const reports = component.nodes[0].children!.find(c => c.data!.id === 'reports/')!;
        expect(reports.expanded).toBe(true);
        expect(component.selected!.data!.id).toBe('reports/2026/');
    }));

    // The revealed folder is marked expanded, and a programmatic expand fires no
    // onNodeExpand — so without loading here it renders open and empty, and its
    // toggler then needs two clicks to show anything.
    it('loads the children of the folder it reveals', fakeAsync(() => {
        stubFolders({ '': ['invoices/'], 'invoices/': ['invoices/2025/'] });
        setInputs(SD, 'invoices/');
        flush();

        const invoices = component.nodes[0].children!.find(c => c.data!.id === 'invoices/')!;
        expect(invoices.expanded).toBe(true);
        expect(invoices.children!.map(c => c.data!.id)).toEqual(['invoices/2025/']);
    }));

    // A folders-only listing never names an archive, so a reveal into one would stop at the
    // folder holding it and leave that folder selected.
    it('shows the archive the pane is inside, with its icon, and drops it once the pane leaves', fakeAsync(() => {
        stubFolders({
            '': ['archives/'], 'archives/': ['archives/old/'],
            'archives/bundle.zip!/': ['archives/bundle.zip!/etl/'],
        });
        setInputs(SD, 'archives/bundle.zip!/etl/');
        flush();
        fixture.detectChanges();

        const archives = childNode('archives/');
        expect(archives.children!.map(c => c.data!.id)).toEqual(['archives/old/', 'archives/bundle.zip!/']);
        const archive = archives.children![1];
        expect(archive.label).toBe('bundle.zip');
        expect(archive.data!.permission).toBe('READ');
        expect(archive.children!.map(c => c.data!.id)).toEqual(['archives/bundle.zip!/etl/']);
        expect(component.selected?.data!.id).toBe('archives/bundle.zip!/etl/');
        const row = (fixture.nativeElement as HTMLElement).querySelector('[data-folder-id="archives/bundle.zip!/"]')!;
        expect(row.querySelector('i.pi-box')).not.toBeNull();
        expect(row.querySelector('svg')).toBeNull();

        setInputs(SD, 'archives/');
        flush();

        expect(childNode('archives/').children!.map(c => c.data!.id)).toEqual(['archives/old/']);
        expect(component.selected?.data!.id).toBe('archives/');
    }));

    // A change from another pane re-lists the archive's parent while this one is inside: a
    // folders-only listing never names the archive, and nothing would reveal it again.
    it('keeps the archive the pane is inside when its parent lists again', fakeAsync(() => {
        stubFolders({ '': ['archives/'], 'archives/': ['archives/old/'], 'archives/bundle.zip!/': [] });
        setInputs(SD, 'archives/bundle.zip!/');
        flush();

        void component.invalidate('archives/');
        flush();

        expect(childNode('archives/').children!.map(c => c.data!.id))
            .toEqual(['archives/old/', 'archives/bundle.zip!/']);
    }));

    // A failed listing stays retryable: a graft onto it would be pruned as "listed and empty".
    it('does not graft an archive onto a folder whose listing failed', fakeAsync(() => {
        s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => parentId === 'archives/'
            ? throwError(() => new Error('down'))
            : of(listing(parentId === '' ? [folderItem(sd, 'archives/')] : [])));
        setInputs(SD, 'archives/bundle.zip!/');
        flush();

        const archives = childNode('archives/');
        expect(archives.children).toEqual([]);
        expect(archives.leaf).toBe(false);
    }));

    // A folder holding only the archive is listed and empty once the graft goes; read as never
    // listed, it would drop the next folder created in it.
    it('leaves a folder emptied of its archive listed, so a new folder still joins it', fakeAsync(() => {
        stubFolders({ '': ['archives/', 'docs/'], 'archives/bundle.zip!/': [] });
        setInputs(SD, 'archives/bundle.zip!/');
        flush();
        expect(childNode('archives/').children!.map(c => c.data!.id)).toEqual(['archives/bundle.zip!/']);

        // Out to a sibling: going back into `archives/` itself would re-list it and hide the bug.
        setInputs(SD, 'docs/');
        flush();
        expect(childNode('archives/').leaf).toBe(true);

        added('archives/', folderItem(SD, 'archives/new/'));
        expect(childNode('archives/').children!.map(c => c.data!.id)).toEqual(['archives/new/']);
    }));

    // `children: []` means "never listed" only while `leaf` is false; a folder
    // listed and found empty must not be re-listed on every reveal. The root is
    // empty here on purpose — with children the guard's other half short-circuits
    // and `leaf` is never consulted, which is what the sibling test above covers.
    it('does not re-list a revealed folder already known to be empty', fakeAsync(() => {
        stubFolders({ '': [] });
        setInputs(SD, '');
        flush();

        expect(rootListCalls()).toBe(1);
    }));

    // initRoot has already attempted the root by the time the reveal lands on it,
    // a failure included — retrying there lists twice for one connection load.
    it('does not re-list a bucket root whose listing failed', fakeAsync(() => {
        s3.listItems.mockReturnValue(throwError(() => new Error('boom')));
        setInputs(SD, '');
        flush();

        expect(rootListCalls()).toBe(1);
    }));

    // A folder whose listing failed keeps its toggler and is listed again on the
    // next reveal; treating the failure as "listed and empty" strands it, because
    // nothing else in the component ever re-lists a collapsed node.
    it('re-lists a folder whose listing failed', fakeAsync(() => {
        let reportsCalls = 0;
        s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => {
            if (parentId !== 'reports/') {
                return of(listing(parentId === '' ? [folderItem(sd, 'reports/')] : []));
            }
            return ++reportsCalls === 1
                ? throwError(() => new Error('boom'))
                : of(listing([]));
        });
        setInputs(SD, 'reports/');
        flush();
        expect(childNode('reports/').leaf, 'a failed listing must not pass for an empty folder').toBeFalsy();

        setInputs(SD, '');
        flush();
        setInputs(SD, 'reports/');
        flush();

        expect(reportsCalls).toBe(2);
    }));

    // Two listings of one folder can be in flight at once — the user drills two
    // levels down faster than the first returns. The later reveal picks a child out
    // of the array the first listing is about to replace, so writing it would orphan
    // the node the tree has already selected.
    it('does not let a superseded reveal overwrite the newer one', fakeAsync(() => {
        const gate = new Subject<FolderListing>();
        let reportsCalls = 0;
        s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => {
            if (parentId === '') {
                return of(listing([folderItem(sd, 'reports/')]));
            }
            if (parentId === 'reports/') {
                return ++reportsCalls === 1
                    ? gate.asObservable()
                    : of(listing([folderItem(sd, 'reports/2026/')]));
            }
            return of(listing([]));
        });
        setInputs(SD, 'reports/'); // reveal 1 — its listing of reports/ hangs
        flush();

        setInputs(SD, 'reports/2026/'); // reveal 2 — lists reports/ again and lands
        flush();
        const selected = component.selected;

        gate.next(listing([folderItem(SD, 'reports/stale/')]));
        gate.complete();
        flush();

        expect(childNode('reports/').children!.map(c => c.data!.id)).toEqual(['reports/2026/']);
        expect(childNode('reports/').children, 'the selected node must still be in the tree').toContain(selected!);
    }));

    // Collapsing emits no navigation, so nothing else re-reveals: an unrelated input
    // change must not undo it. Every cut and clear mints a new CutPaths reference.
    it('leaves a collapsed ancestor collapsed when only the cut set changes', fakeAsync(() => {
        stubFolders({ '': ['reports/'], 'reports/': ['reports/2026/'] });
        setInputs(SD, 'reports/2026/');
        flush();
        const reports = component.nodes[0].children!.find(c => c.data!.id === 'reports/')!;
        reports.expanded = false;

        fixture.componentRef.setInput('cutPaths', new CutPaths([
            { id: 'reports/', parentId: parentOf('reports/'), displayPath: 'reports/', name: 'reports', isFolder: true, extension: '' },
        ]));
        fixture.detectChanges();
        flush();

        expect(reports.expanded).toBe(false);
    }));

    // Restore-from-reload delivers the descriptor and a non-root folder in the SAME
    // change pass, while initRoot's child load is still in flight. The reveal has to
    // wait for the root rather than give up, or the tree sits collapsed on the bucket
    // while the breadcrumb and file list have already navigated into the folder.
    it('reveals a folder delivered in the same change pass as the descriptor', fakeAsync(() => {
        stubFolders({ '': ['reports/'] });
        setInputs(SD, 'reports/');
        flush();

        expect(component.selected!.data!.id).toBe('reports/');
        expect(component.nodes[0].children!.find(c => c.data!.id === 'reports/')).toBeTruthy();
    }));

    // initRoot already lists the bucket root; a reveal that re-entered loadChildren
    // for it would duplicate that request on every restore.
    it('lists the bucket root once when revealing on first render', fakeAsync(() => {
        stubFolders({ '': ['reports/'] });
        setInputs(SD, 'reports/');
        flush();

        expect(rootListCalls()).toBe(1);
    }));

    it('re-reveals when only the folder changes', fakeAsync(() => {
        stubFolders({ '': ['reports/', 'media/'] });
        setInputs(SD, '');
        flush();
        expect(component.selected!.data!.id).toBe('');

        setInputs(SD, 'media/');
        flush();
        expect(component.selected!.data!.id).toBe('media/');
    }));

    it('clears the tree when the descriptor goes away', fakeAsync(() => {
        stubFolders({ '': ['reports/'] });
        setInputs(SD);
        flush();
        expect(component.nodes.length).toBe(1);

        setInputs(null);
        flush();
        expect(component.nodes).toEqual([]);
        expect(component.selected).toBeNull();
    }));

    // S3 returns CommonPrefixes in byte order, which puts every capitalised name
    // ahead of every lowercase one ('Zebra' < 'apple' by code point). The tree has
    // to read as A-Z the way the file list does, so it sorts with the same
    // comparator rather than trusting the listing order.
    it('sorts folder children A-Z rather than leaving them in listing order', fakeAsync(() => {
        stubFolders({ '': ['Zebra/', 'apple/', 'Mango/'] });
        setInputs(SD);
        flush();
        expect(component.nodes[0].children!.map(c => c.label)).toEqual(['apple', 'Mango', 'Zebra']);
    }));

    // Revealing one level deeper than 'reports/' is what forces its children to
    // load — reveal only lists a level when it has to descend past it.
    it('sorts children at every level, not only the bucket root', fakeAsync(() => {
        stubFolders({ '': ['reports/'], 'reports/': ['reports/zulu/', 'reports/alpha/', 'reports/Beta/'] });
        setInputs(SD, 'reports/alpha/');
        flush();

        const reports = component.nodes[0].children!.find(c => c.data!.id === 'reports/')!;
        expect(reports.children!.map(c => c.label)).toEqual(['alpha', 'Beta', 'zulu']);
    }));

    it('keeps the order a connector ranked its folders in', fakeAsync(() => {
        s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => of(listing(parentId !== '' ? [] : [
            { ...folderItem(sd, 'artifacts/'), rank: 2 },
            { ...folderItem(sd, 'code/'), rank: 0 },
            { ...folderItem(sd, 'releases/'), rank: 1 },
        ])));
        setInputs(SD);
        flush();

        expect(component.nodes[0].children!.map(c => c.label))
            .toEqual(['code', 'releases', 'artifacts']);
    }));

    it('dims a folder node held as a cut', fakeAsync(() => {
        stubFolders({ '': ['reports/'] });
        setInputs(SD);
        flush();

        fixture.componentRef.setInput('cutPaths', new CutPaths([{ id: 'reports/', parentId: parentOf('reports/'), displayPath: 'reports/', name: 'reports', isFolder: true, extension: '' }]));
        fixture.detectChanges();

        const node = fixture.nativeElement.querySelector('[data-testid="folder-node-reports"]');
        expect(node.classList).toContain('is-cut');
        // The class alone would pass with the tree's stylesheet never registered.
        expect(getComputedStyle(node).opacity).toBe('0.55');
    }));

    // CutPaths is built from absolute ids, so the node probe must be too. Only a
    // scoped descriptor can see them diverge, and strictTemplates would not flag it.
    it('dims a folder node held as a cut on a SCOPED connection', fakeAsync(() => {
        const scoped: ConnectionScope = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' };
        // listItems is called with the ABSOLUTE folder id, so the stub is keyed by
        // that, not by the node's display path.
        stubFolders({ 'team/docs/': ['team/docs/reports/'] });
        setInputs(scoped);
        flush();

        fixture.componentRef.setInput('cutPaths', new CutPaths([{
                id: 'team/docs/reports/', parentId: 'team/docs/',
                displayPath: 'reports/', name: 'reports', isFolder: true, extension: '',
            }]));
        fixture.detectChanges();

        const node = fixture.nativeElement.querySelector('[data-testid="folder-node-reports"]');
        expect(node.classList).toContain('is-cut');
    }));

    // The pane lists the same folder beside this and says so inline; a toast from here
    // too was one of four for one network failure (T9).
    it('clears the spinner, and leaves the failure to the pane, when a folder load fails', fakeAsync(() => {
        s3.listItems.mockReturnValue(throwError(() => new Error('boom')));
        setInputs(SD);
        flush();
        expect(component.loading).toBe(false);
        expect(component.nodes[0].loading).toBeFalsy();
        expect(component.nodes[0].leaf).toBe(false);
        expect(messages.add).not.toHaveBeenCalled();
    }));

    // The arrow is drawn on every folder because the tree lists lazily. An expand
    // that turns up nothing removes the arrow and leaves no other trace.
    it('opens a folder whose expand finds no subfolders', fakeAsync(() => {
        stubFolders({ '': ['reports/'], 'reports/': [] });
        setInputs(SD);
        flush();

        expect(expand(childNode('reports/'))).toEqual(['reports/']);
    }));

    // This is the one navigation that does not start at onSelect, so it is the one
    // place the level could be dropped while every other route to the pane keeps it.
    it('carries the level held in a folder it opens on an empty expand', fakeAsync(() => {
        s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => of(listing(parentId === ''
            ? [{ ...folderItem(sd, 'reports/'), permission: 'READ' } as ExplorerItem]
            : [])));
        setInputs(SD);
        flush();

        expect(expandTo(childNode('reports/')))
            .toEqual([{ folderId: 'reports/', permission: 'READ' }]);
    }));

    it('does not navigate when the expand finds subfolders', fakeAsync(() => {
        stubFolders({ '': ['reports/'], 'reports/': ['reports/2026/'] });
        setInputs(SD);
        flush();

        expect(expand(childNode('reports/'))).toEqual([]);
    }));

    // A failed listing leaves the node in exactly the same shape as an empty one,
    // so without a separate success signal this would navigate on top of the toast.
    it('does not navigate when the folder listing fails', fakeAsync(() => {
        s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => parentId === 'reports/'
            ? throwError(() => new Error('boom'))
            : of(listing(parentId === '' ? [folderItem(sd, 'reports/')] : [])));
        setInputs(SD);
        flush();

        expect(expand(childNode('reports/'))).toEqual([]);
        // An expand the user asked for is the one failure here only a toast can report.
        expect(messages.add).toHaveBeenCalledTimes(1);
        // An expand the user asked for is the one failure here only a toast can report.
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'error', summary: expect.stringContaining('Could not load this folder'),
        }));
    }));

    // Navigating to the folder the user is already in would clear the file list's
    // selection and push a history entry for a move that never happened.
    it('does not navigate when the expanded folder is the one already open', fakeAsync(() => {
        stubFolders({ '': ['reports/'], 'reports/': [] });
        setInputs(SD, 'reports/');
        flush();

        expect(expand(childNode('reports/'))).toEqual([]);
    }));

    // A slow listing outlives the click that started it. Emitting on a stale one
    // reopens a node the user has since collapsed, or drags them back from wherever
    // they went while it was in flight.
    describe('a listing that outlives its expand', () => {

        /** Holds the listing of `reports/` open until the returned subject emits. */
        function gateReports(): Subject<FolderListing> {
            const gate = new Subject<FolderListing>();
            s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => parentId === 'reports/'
                ? gate.asObservable()
                : of(listing(parentId === '' ? [folderItem(sd, 'reports/')] : [])));
            return gate;
        }

        it('does not navigate when the node was collapsed while it was in flight', fakeAsync(() => {
            const gate = gateReports();
            setInputs(SD);
            flush();
            const reports = childNode('reports/');
            const emitted: string[] = [];
            component.selectFolder.subscribe(selection => emitted.push(selection.folderId));

            void component.onExpand({ node: reports } as any);
            reports.expanded = false; // the user clicked the toggler again
            gate.next(listing([]));
            gate.complete();
            flush();

            expect(emitted).toEqual([]);
        }));

        it('does not navigate when the user moved to another folder meanwhile', fakeAsync(() => {
            const gate = gateReports();
            setInputs(SD);
            flush();
            const reports = childNode('reports/');
            reports.expanded = true;
            const emitted: string[] = [];
            component.selectFolder.subscribe(selection => emitted.push(selection.folderId));

            void component.onExpand({ node: reports } as any);
            fixture.componentRef.setInput('folderId', 'media/');
            fixture.detectChanges();
            gate.next(listing([]));
            gate.complete();
            flush();

            expect(emitted).toEqual([]);
        }));
    });

    // PrimeNG treats a click on the selected row as an unselect, which would blank
    // the highlight on the folder the content pane is showing.
    it('keeps the open folder highlighted when its row is clicked again', fakeAsync(() => {
        stubFolders({ '': ['reports/'], 'reports/': [] });
        setInputs(SD, 'reports/');
        flush();
        fixture.detectChanges();

        const label = fixture.nativeElement.querySelector('[data-testid="folder-node-reports"]') as HTMLElement;
        expect(label, 'the folder node must have rendered').toBeTruthy();
        const row = label.closest('.p-tree-node-content') as HTMLElement;
        expect(row.classList.contains('p-tree-node-selected'), 'precondition: the open folder starts highlighted').toBe(true);

        row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        flush();
        fixture.detectChanges();

        expect(row.classList.contains('p-tree-node-selected')).toBe(true);
    }));

    // Restoring the highlight costs the second click its navigation, so a row that
    // is highlighted but is NOT the open folder — reveal has several early returns
    // that leave the two disagreeing — would otherwise become unreachable.
    it('still navigates when the clicked row is not the folder that is open', fakeAsync(() => {
        stubFolders({ '': ['reports/'], 'reports/': [] });
        setInputs(SD, 'reports/');
        flush();
        const emitted: string[] = [];
        component.selectFolder.subscribe(selection => emitted.push(selection.folderId));

        component.onUnselect({ node: childNode('reports/') } as any);
        flush();

        expect(emitted).toEqual([]);

        fixture.componentRef.setInput('folderId', 'elsewhere/');
        fixture.detectChanges();
        flush();
        component.onUnselect({ node: childNode('reports/') } as any);
        flush();

        expect(emitted).toEqual(['reports/']);
    }));

    // Without this the left pane silently goes stale after New folder, delete or
    // move — the kind of divergence that makes a view feel second-class.
    describe('invalidate', () => {

        // A transfer publishes one change per object, so the view can call this
        // hundreds of times for one drag; each call would otherwise blank the subtree.
        it('coalesces overlapping invalidations of one node', fakeAsync(() => {
            stubFolders({ '': ['reports/'], 'reports/': [] });
            setInputs(SD, 'reports/');
            flush();
            const before = vi.mocked(s3.listItems).mock.calls.filter(a => a[1] === 'reports/').length;

            void component.invalidate('reports/');
            void component.invalidate('reports/');
            void component.invalidate('reports/');
            flush();

            const after = vi.mocked(s3.listItems).mock.calls.filter(a => a[1] === 'reports/').length;
            expect(after - before).toBe(2);
        }));

        // The in-flight listing was issued before the newest change landed, so
        // dropping the overlapping call outright leaves the last object of a
        // transfer — the one that empties the folder — invisible in the tree.
        it('re-lists once more for a change that lands mid-reload', fakeAsync(() => {
            // The first reload hangs on the gate, so the second call provably
            // overlaps it rather than racing a timer. The gate opens on the second
            // listing because the reveal takes the first one.
            const gate = new Subject<FolderListing>();
            let reportsCalls = 0;
            s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => {
                if (parentId !== 'reports/') {
                    return of(listing(parentId === '' ? [folderItem(sd, 'reports/')] : []));
                }
                return ++reportsCalls === 2 ? gate.asObservable() : of(listing([]));
            });
            setInputs(SD, 'reports/');
            flush();
            const before = reportsCalls;

            void component.invalidate('reports/');
            void component.invalidate('reports/');
            // The transfer's last object emptied the folder, but this listing was
            // issued before that and still reports the old contents.
            gate.next(listing([folderItem(SD, 'reports/gone/')]));
            gate.complete();
            flush();

            expect(reportsCalls - before).toBe(2);
            const node = component.nodes[0].children!.find(n => n.data!.id === 'reports/');
            expect(node!.children!.length).toBe(0);
        }));

        it('re-lists an expanded node so a new subfolder appears', fakeAsync(() => {
            stubFolders({ '': ['reports/'], 'reports/': [] });
            setInputs(SD, 'reports/');
            flush();

            stubFolders({ '': ['reports/'], 'reports/': ['reports/q1/'] });
            void component.invalidate('reports/');
            flush();

            const reports = component.nodes[0].children!.find(c => c.data!.id === 'reports/')!;
            expect(reports.children!.map(c => c.data!.id)).toEqual(['reports/q1/']);
        }));

        it('drops cached children of a collapsed node without re-listing', fakeAsync(() => {
            stubFolders({ '': ['reports/'], 'reports/': ['reports/q1/'] });
            setInputs(SD, 'reports/');
            flush();

            const reports = component.nodes[0].children!.find(c => c.data!.id === 'reports/')!;
            reports.expanded = false;
            s3.listItems.mockClear();

            void component.invalidate('reports/');
            flush();

            expect(reports.children).toEqual([]);
            expect(s3.listItems).not.toHaveBeenCalled();
        }));

        it('re-lists the bucket root', fakeAsync(() => {
            stubFolders({ '': ['reports/'] });
            setInputs(SD);
            flush();

            stubFolders({ '': ['reports/', 'archive/'] });
            void component.invalidate('');
            flush();

            // 'archive' first despite being listed second: a re-list goes through
            // loadChildren, so it lands A-Z like every other level.
            expect(component.nodes[0].children!.map(c => c.data!.id)).toEqual(['archive/', 'reports/']);
        }));

        it('is a no-op for a folder that is not in the tree', fakeAsync(() => {
            stubFolders({ '': ['reports/'] });
            setInputs(SD);
            flush();
            s3.listItems.mockClear();

            expect(() => { void component.invalidate('nope/deeper/'); }).not.toThrow();
            flush();
            expect(s3.listItems).not.toHaveBeenCalled();
        }));

        // A fresh node for every child closed the branch open below the re-listed node and
        // left `selected` on a node no longer in the tree.
        it('keeps the open branch below a re-listed node', fakeAsync(() => {
            stubFolders({ '': ['a/', 'x/'], 'a/': ['a/b/'], 'a/b/': [] });
            setInputs(SD, 'a/b/');
            flush();
            const a = childNode('a/');
            const b = a.children![0];

            void component.invalidate('');
            flush();

            expect(childNode('a/')).toBe(a);
            expect(a.expanded).toBe(true);
            expect(a.children![0]).toBe(b);
            expect(component.selected).toBe(b);
        }));

        // The root lists files too, so its folders run onto later pages: the open one may sit
        // on a page the re-list has not reached yet.
        it('keeps the open branch when it lies past the first page of a re-list', fakeAsync(() => {
            s3.listItemsPage.mockImplementation((sd: ConnectionScope, parentId: string, opts?: PageOptions) => of(parentId !== '' ? { rows: [] }
                : opts?.token ? { rows: [folderItem(sd, 'zz/')] }
                    : { rows: [folderItem(sd, 'a/')], nextToken: 'p2' }));
            setInputs(SD, 'zz/');
            flush();
            const zz = childNode('zz/');
            expect(component.selected).toBe(zz);

            void component.invalidate('');
            flush();

            expect(childNode('zz/')).toBe(zz);
            expect(component.selected).toBe(zz);
        }));

        it('keeps a folder removed before its page was shown off that page', fakeAsync(() => {
            s3.listItemsPage.mockImplementation((sd: ConnectionScope, parentId: string, opts?: PageOptions) => of(parentId !== '' ? { rows: [] }
                : opts?.token ? { rows: [folderItem(sd, 'y/'), folderItem(sd, 'z/')] }
                    : { rows: [folderItem(sd, 'a/')], nextToken: 'p2' }));
            setInputs(SD, '');
            flush();

            changes$.next({ storage: SD, parentId: '', entryIsFolder: true,
                entry: { row: folderItem(SD, 'z/'), gone: true } });
            component.onLoadMore(component.nodes[0].children!.find(child => child.data!.more)!);
            flush();

            expect(component.nodes[0].children!.filter(child => !child.data!.more).map(child => child.data!.id))
                .toEqual(['a/', 'y/']);
        }));

        it('drops a rank the re-list no longer gives', fakeAsync(() => {
            s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => of(listing(parentId === '' ? [{ ...folderItem(sd, 'a/'), rank: 3 }] : [])));
            setInputs(SD);
            flush();

            stubFolders({ '': ['a/'] });
            void component.invalidate('');
            flush();

            expect(childNode('a/').data!.rank).toBeUndefined();
        }));

        it('drops a child the re-list no longer names, and takes the new level of one it does', fakeAsync(() => {
            stubFolders({ '': ['a/', 'x/'] });
            setInputs(SD);
            flush();

            s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => of(listing(parentId === '' ? [{ ...folderItem(sd, 'a/'), permission: 'READ' as PlacePermission }] : [])));
            void component.invalidate('');
            flush();

            expect(component.nodes[0].children!.map(c => c.data!.id)).toEqual(['a/']);
            expect(childNode('a/').data!.permission).toBe('READ');
        }));
    });

    describe('applyChange', () => {
        const childIds = (node: {
            children?: {
                data?: {
                    id: string;
                };
            }[];
        }) => (node.children ?? []).map(child => child.data!.id);
        const folderRow = (id: string) => folderItem(SD, id);
        const fileRow = (id: string): ExplorerItem => ({
            id, parentId: parentOf(id), name: id.split('/').pop()!, displayPath: id,
            isFolder: false, extension: 'txt',
        });

        /** Open on a/b/ with x/ expanded beside it: x/ is on no path to the open folder. */
        function openBeside(): void {
            stubFolders({ '': ['a/', 'x/'], 'a/': ['a/b/'], 'a/b/': [], 'x/': ['x/y/'], 'x/y/': [] });
            setInputs(SD, 'a/b/');
            flush();
            expand(childNode('x/'));
            expand(childNode('x/').children![0]);
        }

        // Folders moved out of the folder the pane shows: the pane drops their rows, and the
        // tree's node for that folder must drop them too.
        describe('folders moved out of the open folder', () => {
            const drawn = () => Array.from((fixture.nativeElement as HTMLElement)
                .querySelectorAll<HTMLElement>('[data-testid^="folder-node-"]'))
                .map(el => el.getAttribute('data-testid')!.slice('folder-node-'.length));
            beforeEach(() => {
                stubFolders({ '': ['a/'], 'a/': ['a/b/', 'a/c/', 'a/d/'], 'a/b/': [], 'a/c/': [], 'a/d/': [] });
            });

            it('drops them when each is named gone', fakeAsync(() => {
                setInputs(SD, 'a/');
                flush();
                fixture.detectChanges();
                expect(drawn(), 'precondition').toEqual(['root', 'a', 'a/b', 'a/c', 'a/d']);
                stubFolders({ '': ['a/'], 'a/': ['a/d/'], 'a/d/': [] });

                for (const id of ['a/b/', 'a/c/']) {
                    changes$.next({ storage: SD, parentId: 'a/', entryIsFolder: true,
                        entry: { row: folderRow(id), gone: true } });
                }
                flush();

                expect(childIds(childNode('a/'))).toEqual(['a/d/']);
                fixture.detectChanges();
                expect(drawn()).toEqual(['root', 'a', 'a/d']);
            }));

            it('drops them once undescribed changes there re-list it', fakeAsync(() => {
                setInputs(SD, 'a/');
                flush();
                fixture.detectChanges();
                expect(drawn(), 'precondition').toEqual(['root', 'a', 'a/b', 'a/c', 'a/d']);
                stubFolders({ '': ['a/'], 'a/': ['a/d/'], 'a/d/': [] });

                for (let i = 0; i < 5; i++) {
                    changes$.next({ storage: SD, parentId: 'a/', entryIsFolder: true });
                }
                flush();

                expect(childIds(childNode('a/'))).toEqual(['a/d/']);
                fixture.detectChanges();
                expect(drawn()).toEqual(['root', 'a', 'a/d']);
            }));
        });

        // Moving everything out of a/x/c/ empties a/x/c/ and a/x/ too: an S3 folder exists only
        // while something sits under it.
        describe('folders emptied by moving everything out of them', () => {
            const drawn = () => Array.from((fixture.nativeElement as HTMLElement)
                .querySelectorAll<HTMLElement>('[data-testid^="folder-node-"]'))
                .map(el => el.getAttribute('data-testid')!.slice('folder-node-'.length));

            function openDeep(): void {
                stubFolders({ '': ['a/'], 'a/': ['a/keep/', 'a/x/'], 'a/keep/': [], 'a/x/': ['a/x/c/'],
                    'a/x/c/': ['a/x/c/1/', 'a/x/c/2/'], 'a/x/c/1/': [], 'a/x/c/2/': [] });
                setInputs(SD, 'a/x/c/');
                flush();
                fixture.detectChanges();
                expect(drawn(), 'precondition').toEqual(['root', 'a', 'a/keep', 'a/x', 'a/x/c', 'a/x/c/1', 'a/x/c/2']);
                // What the server holds once the move is done.
                stubFolders({ '': ['a/'], 'a/': ['a/keep/'], 'a/keep/': [] });
            }

            function goUpTo(folderId: string): void {
                fixture.componentRef.setInput('folderId', folderId);
                fixture.detectChanges();
                flush();
                fixture.detectChanges();
            }

            it('drops them once the pane goes up, after one change per object', fakeAsync(() => {
                openDeep();
                for (let i = 0; i < 2; i++) {
                    changes$.next({ storage: SD, parentId: 'a/x/c/', entryIsFolder: true });
                }
                removalsEnded('a/x/c/', 'a/x/c/1/', 'a/x/c/2/');
                flush();

                goUpTo('a/');

                expect(drawn()).toEqual(['root', 'a', 'a/keep']);
            }));

            it('drops them once the pane goes up, after each object and folder is named gone', fakeAsync(() => {
                openDeep();
                for (const id of ['a/x/c/1/', 'a/x/c/2/']) {
                    changes$.next({ storage: SD, parentId: id, entryIsFolder: false,
                        entry: { row: fileRow(id + 'f.log'), gone: true } });
                    changes$.next({ storage: SD, parentId: 'a/x/c/', entryIsFolder: true,
                        entry: { row: folderRow(id), gone: true } });
                }
                removalsEnded('a/x/c/', 'a/x/c/1/', 'a/x/c/2/');
                flush();

                goUpTo('a/');

                expect(drawn()).toEqual(['root', 'a', 'a/keep']);
            }));
        });

        // None of its folders can empty before the last object leaves.
        it('checks the folders above once, when the removals end, not once per object', fakeAsync(() => {
            openBeside();
            s3.listItems.mockClear();

            for (let i = 0; i < 10; i++) {
                changes$.next({ storage: SD, parentId: 'x/y/', entryIsFolder: false,
                    entry: { row: fileRow(`x/y/f${i}.txt`), gone: true } });
                tick(200);
            }
            expect(listCalls('x/'), 'while removals continue').toBe(0);

            removalsEnded('x/y/');
            flush();
            expect(listCalls('x/')).toBe(1);
        }));

        // Create folder from the menu of a tree node off the open path.
        it('adds a folder created on a branch beside the open folder, without a listing', fakeAsync(() => {
            openBeside();
            const before = listCalls('x/y/');

            added('x/y/', folderRow('x/y/new/'));
            flush();

            expect(childIds(childNode('x/').children![0])).toEqual(['x/y/new/']);
            expect(listCalls('x/y/')).toBe(before);
        }));

        it('adds the folders on the way down to something added deeper than the tree has listed', fakeAsync(() => {
            openBeside();

            changes$.next({ storage: SD, parentId: 'x/y/p/q/', entryIsFolder: false,
                entry: { row: fileRow('x/y/p/q/f.txt') } });
            flush();

            expect(childIds(childNode('x/').children![0])).toEqual(['x/y/p/']);
        }));

        // A transfer publishes one change per object into the same folder.
        it('skips the walk down once the tree holds the folder', fakeAsync(() => {
            openBeside();
            s3.ancestors.mockClear();

            changes$.next({ storage: SD, parentId: 'x/y/', entryIsFolder: false,
                entry: { row: fileRow('x/y/f.txt') } });
            flush();

            expect(s3.ancestors).not.toHaveBeenCalled();
        }));

        // A pause in the removals is not their end: nothing re-lists until the producer says so,
        // and then at once.
        it('checks for emptied folders when the removals end, never on a pause in them', fakeAsync(() => {
            openBeside();
            const before = listCalls('x/');

            changes$.next({ storage: SD, parentId: 'x/y/', entryIsFolder: false,
                entry: { row: fileRow('x/y/f.txt'), gone: true } });
            tick(10_000);
            expect(listCalls('x/'), 'a pause is not the end of the removals').toBe(before);

            removalsEnded('x/y/');
            // Microtasks only: no time passes.
            flushMicrotasks();
            expect(listCalls('x/'), 'at once').toBe(before + 1);
            flush();
        }));

        it('ignores the folders removals left in another storage', fakeAsync(() => {
            openBeside();
            s3.listItems.mockClear();

            foldersLeft$.next({ storage: { connectionId: 'c', rootId: 'other' }, folderIds: ['x/y/'] });
            flush();

            expect(s3.listItems).not.toHaveBeenCalled();
        }));

        // A delete is committed only once its Undo lapses, so a listing taken when the change
        // lands still names the folder: the tree kept it for the length of the Undo window.
        it('takes a folder that left out at once, without listing its parent', fakeAsync(() => {
            openBeside();
            const before = listCalls('x/');

            changes$.next({ storage: SD, parentId: 'x/', entryIsFolder: true,
                entry: { row: folderRow('x/y/'), gone: true } });

            expect(childIds(childNode('x/'))).toEqual([]);
            expect(childNode('x/').leaf).toBe(true);
            flush();
            expect(listCalls('x/')).toBe(before);
        }));

        // Its last object gone, the open folder may no longer exist, but the pane still shows it
        // and the user may be about to upload into it: it is checked once the pane leaves.
        it('re-lists an emptied open folder\'s parent once the pane leaves it', fakeAsync(() => {
            openBeside();
            s3.listItems.mockClear();

            changes$.next({ storage: SD, parentId: 'a/b/', entryIsFolder: false,
                entry: { row: fileRow('a/b/f.txt'), gone: true } });
            removalsEnded('a/b/');
            flush();
            expect(s3.listItems).not.toHaveBeenCalled();

            stubFolders({ '': ['a/', 'x/'], 'a/': [], 'x/': ['x/y/'], 'x/y/': [] });
            fixture.componentRef.setInput('folderId', 'x/');
            fixture.detectChanges();
            flush();

            expect(listCalls('a/')).toBe(1);
            expect(childIds(childNode('a/'))).toEqual([]);
        }));

        // An S3 prefix holding nothing but the emptied folder goes with it, up to the open path.
        it('re-lists every folder above an emptied one, up to the open path', fakeAsync(() => {
            openBeside();
            const before = { x: listCalls('x/'), root: listCalls('') };

            stubFolders({ '': ['a/'], 'a/': ['a/b/'], 'a/b/': [], 'x/': [] });
            changes$.next({ storage: SD, parentId: 'x/y/', entryIsFolder: false,
                entry: { row: fileRow('x/y/f.txt'), gone: true } });
            removalsEnded('x/y/');
            flush();

            expect(listCalls('x/')).toBe(before.x + 1);
            expect(listCalls('')).toBe(before.root + 1);
            expect(childIds(component.nodes[0])).toEqual(['a/']);
        }));

        // A listing of the parent issued before the delete landed still names the folder.
        it('re-lists once more for a folder removed while its parent is being listed', fakeAsync(() => {
            openBeside();
            const gate = new Subject<FolderListing>();
            let xCalls = 0;
            const others: Record<string, string[]> = { '': ['a/', 'x/'], 'a/': ['a/b/'] };
            s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => parentId !== 'x/'
                ? of(listing((others[parentId] ?? []).map(id => folderItem(sd, id))))
                : ++xCalls === 1 ? gate.asObservable() : of(listing([])));
            void component.invalidate('x/');

            changes$.next({ storage: SD, parentId: 'x/', entryIsFolder: true, deleted: true,
                entry: { row: folderRow('x/y/'), gone: true } });
            gate.next(listing([folderRow('x/y/')]));
            gate.complete();
            flush();

            expect(childIds(childNode('x/'))).toEqual([]);
        }));

        // The pane goes on showing the open folder until the delete is sent; the tree keeps it
        // highlighted until then, and lets it go once the delete commits.
        it('keeps the open folder while its delete waits on Undo', fakeAsync(() => {
            openBeside();
            const gone = { storage: SD, parentId: 'a/', entryIsFolder: true,
                entry: { row: folderRow('a/b/'), gone: true as const } };
            const b = childNode('a/').children![0];

            changes$.next({ ...gone, staged: true });
            flush();
            expect(childIds(childNode('a/'))).toEqual(['a/b/']);
            expect(component.selected).toBe(b);

            changes$.next(gone);
            flush();
            expect(childIds(childNode('a/'))).toEqual([]);
        }));

        it('re-lists a folder above several emptied ones once', fakeAsync(() => {
            openBeside();
            stubFolders({ '': ['a/', 'x/'], 'a/': ['a/b/'], 'a/b/': [], 'x/': ['x/y/', 'x/z/'], 'x/y/': [], 'x/z/': [] });
            void component.invalidate('x/');
            flush();
            s3.listItems.mockClear();

            for (const id of ['x/y/', 'x/z/']) {
                changes$.next({ storage: SD, parentId: id, entryIsFolder: false,
                    entry: { row: fileRow(id + 'f.txt'), gone: true } });
            }
            removalsEnded('x/y/', 'x/z/');
            flush();

            expect(listCalls('x/')).toBe(1);
        }));

        // The folder that held it may have gone with it, which only its own parent's listing says.
        it('re-lists the node above a folder emptied below what the tree has listed', fakeAsync(() => {
            openBeside();
            const before = listCalls('x/y/');

            changes$.next({ storage: SD, parentId: 'x/y/p/q/', entryIsFolder: false,
                entry: { row: fileRow('x/y/p/q/f.txt'), gone: true } });
            removalsEnded('x/y/p/q/');
            flush();

            expect(listCalls('x/y/')).toBe(before + 1);
        }));

        // An S3 prefix exists only while a key sits under it.
        it('re-lists the node holding a folder that lost a file, keeping the open branch', fakeAsync(() => {
            openBeside();
            const a = childNode('a/');
            const b = a.children![0];

            stubFolders({ '': ['a/'], 'a/': ['a/b/'] });
            changes$.next({ storage: SD, parentId: 'x/', entryIsFolder: false,
                entry: { row: fileRow('x/f.txt'), gone: true } });
            removalsEnded('x/');
            flush();

            expect(childIds(component.nodes[0])).toEqual(['a/']);
            expect(childNode('a/')).toBe(a);
            expect(childNode('a/').children![0]).toBe(b);
            expect(component.selected).toBe(b);
        }));

        // A delete or move out of the open folder publishes one change per file; re-listing
        // its parent for each is the per-object re-list that made the tree flicker.
        it('re-lists nothing for files leaving the open folder or its ancestors', fakeAsync(() => {
            openBeside();
            s3.listItems.mockClear();

            for (const parentId of ['a/b/', 'a/']) {
                changes$.next({ storage: SD, parentId, entryIsFolder: false,
                    entry: { row: fileRow(`${parentId}f.txt`), gone: true } });
            }
            removalsEnded('a/b/', 'a/');
            flush();

            expect(s3.listItems).not.toHaveBeenCalled();
        }));

        it('re-lists the deepest node it holds for a folder change it cannot place', fakeAsync(() => {
            openBeside();
            const before = listCalls('x/y/');

            changes$.next({ storage: SD, parentId: 'x/y/p/', entryIsFolder: true });
            removalsEnded('x/y/p/');
            flush();

            expect(listCalls('x/y/')).toBe(before + 1);
        }));

        // A save names no folder, wherever it lands; re-listing would cost a request per save.
        it('leaves the tree alone for a bare file change', fakeAsync(() => {
            openBeside();
            s3.listItems.mockClear();

            changes$.next({ storage: SD, parentId: 'x/', entryIsFolder: false });
            changes$.next({ storage: SD, parentId: 'x/y/p/', entryIsFolder: false });
            flush();

            expect(s3.listItems).not.toHaveBeenCalled();
        }));

        // A move's source side, undescribed: the folder it left re-lists, and so does the one
        // above it, since what left may have been all of it and taken the folder with it.
        it('re-lists the folder named by a bare folder change, and the one holding it', fakeAsync(() => {
            openBeside();
            s3.listItems.mockClear();

            changes$.next({ storage: SD, parentId: 'x/', entryIsFolder: true });
            removalsEnded('x/');
            flush();

            expect(vi.mocked(s3.listItems).mock.calls.map(args => args[1]).sort()).toEqual(['', 'x/']);
        }));

        // The Undo window: the server is unchanged, so a listing could only bring the row back.
        it('lists nothing for a removal that has not reached the server', fakeAsync(() => {
            openBeside();
            s3.listItems.mockClear();

            changes$.next({ storage: SD, parentId: 'x/y/', entryIsFolder: false, staged: true,
                entry: { row: fileRow('x/y/f.txt'), gone: true } });
            changes$.next({ storage: SD, parentId: 'x/', entryIsFolder: true, staged: true,
                entry: { row: folderRow('x/y/'), gone: true } });
            flush();

            expect(childIds(childNode('x/'))).toEqual([]);
            expect(s3.listItems).not.toHaveBeenCalled();
        }));

        it('ignores a change on another storage', fakeAsync(() => {
            openBeside();

            changes$.next({ storage: { connectionId: 'c', rootId: 'other' }, parentId: 'x/y/',
                entryIsFolder: true, entry: { row: folderRow('x/y/new/') } });
            flush();

            expect(childIds(childNode('x/').children![0])).toEqual([]);
        }));

        it('applies nothing once the storage it was published on has gone', fakeAsync(() => {
            openBeside();
            const chain = new Subject<ExplorerItem[]>();
            s3.ancestors.mockReturnValue(chain);

            changes$.next({ storage: SD, parentId: 'x/y/p/', entryIsFolder: false,
                entry: { row: fileRow('x/y/p/f.txt') } });
            const other = { connectionId: 'c', rootId: 'b2' };
            stubFolders({ '': ['x/'], 'x/': ['x/y/'], 'x/y/': [] });
            setInputs(other);
            flush();
            expand(childNode('x/'));
            expand(childNode('x/').children![0]);
            chain.next([folderItem(other, ''), folderItem(other, 'x/'), folderItem(other, 'x/y/'),
                folderItem(other, 'x/y/p/')]);
            chain.complete();
            flush();

            expect(childIds(childNode('x/').children![0])).toEqual([]);
        }));

        it('ignores a change under folders the tree has not listed', fakeAsync(() => {
            stubFolders({ '': ['a/'] });
            setInputs(SD);
            flush();
            s3.listItems.mockClear();

            added('a/b/', folderRow('a/b/c/'));
            flush();

            expect(s3.listItems).not.toHaveBeenCalled();
            expect(childNode('a/').children).toEqual([]);
        }));
    });

    it('reveals a folder by walking the ancestor chain, not by splitting a path', fakeAsync(() => {
        s3.ancestors.mockReturnValue(of([
            { id: '', parentId: '', name: 'b', displayPath: '', isFolder: true, extension: '' },
            { id: 'a/', parentId: '', name: 'a', displayPath: 'a/', isFolder: true, extension: '' },
            { id: 'a/b/', parentId: 'a/', name: 'b', displayPath: 'a/b/', isFolder: true, extension: '' },
        ]));
        stubFolders({ '': ['a/'], 'a/': ['a/b/'], 'a/b/': [] });
        setInputs(SD, 'a/b/');
        flush();

        expect(s3.ancestors).toHaveBeenCalledWith(SD, 'a/b/');
    }));

    describe('a folder that appeared', () => {
        const childIds = (id: string) => childNode(id).children!.map(child => child.data!.id);

        // A folder upload publishes one change per file, each naming the same top folder;
        // taking it without a listing is what stops the node blanking once per file.
        it('adds a described folder to a listed node without a listing, once', fakeAsync(() => {
            stubFolders({ '': ['reports/'], 'reports/': ['reports/q3/'] });
            setInputs(SD, 'reports/');
            flush();
            const before = listCalls('reports/');

            added('reports/', folderItem(SD, 'reports/archive/'));
            added('reports/', folderItem(SD, 'reports/archive/'));
            flush();

            expect(childIds('reports/')).toEqual(['reports/archive/', 'reports/q3/']);
            expect(listCalls('reports/')).toBe(before);
        }));

        // `leaf` is what says a node was listed and found empty; a folder added there has to
        // give it back its toggler.
        it('turns a listed empty node into a parent', fakeAsync(() => {
            stubFolders({ '': ['reports/'], 'reports/': [] });
            setInputs(SD, 'reports/');
            flush();
            expect(childNode('reports/').leaf).toBe(true);

            added('reports/', folderItem(SD, 'reports/new/'));

            expect(childIds('reports/')).toEqual(['reports/new/']);
            expect(childNode('reports/').leaf).toBe(false);
        }));

        // Its expand lists it; a child added now would be listed over, or worse, shown
        // alongside a stale cache.
        it('leaves a node it has never listed alone', fakeAsync(() => {
            stubFolders({ '': ['other/', 'reports/'], 'reports/': [] });
            setInputs(SD, 'reports/');
            flush();
            const before = listCalls('other/');

            added('other/', folderItem(SD, 'other/new/'));
            flush();

            expect(childIds('other/')).toEqual([]);
            expect(childNode('other/').leaf).toBe(false);
            expect(listCalls('other/')).toBe(before);
        }));

        it('keeps a folder added while the node is loading a listing that predates it', fakeAsync(() => {
            stubFolders({ '': ['reports/'], 'reports/': ['reports/q3/'] });
            setInputs(SD, 'reports/');
            flush();
            const stale = new Subject<FolderListing>();
            s3.listItems.mockReturnValue(stale);
            void component.invalidate('reports/');

            added('reports/', folderItem(SD, 'reports/archive/'));
            stale.next({ rows: [folderItem(SD, 'reports/q3/')] });
            stale.complete();
            flush();

            expect(childIds('reports/')).toEqual(['reports/archive/', 'reports/q3/']);
        }));
    });

    describe('permission carry', () => {
        it('carries a folder row permission onto the item it hands the action layer', () => {
            const node = { data: { id: 'invoices/', displayPath: 'invoices/', name: 'invoices',
                    ancestorIds: ['', 'invoices/'], permission: 'READ' } } as any;
            expect(component.itemFor(node).permission).toBe('READ');
        });

        it('leaves the root node without one — it has no listing row behind it', () => {
            const node = { data: { id: '', displayPath: '', name: 'bucket', ancestorIds: [''] } } as any;
            expect(component.itemFor(node).permission).toBeUndefined();
        });

        // A reload, a deep link, Back/Forward and a pane restore all arrive at a folder
        // with no click, so onSelect never runs and the pane has no other source for the
        // level held there.
        it('announces the folder it reveals and the level held in it', fakeAsync(() => {
            s3.listItems.mockImplementation((sd: ConnectionScope, parentId: string) => of(listing(parentId === ''
                ? [{ ...folderItem(sd, 'invoices/'), permission: 'READ' } as ExplorerItem]
                : [])));
            const emitted: unknown[] = [];
            component.folderResolved.subscribe(resolved => emitted.push(resolved));

            setInputs(SD, 'invoices/');
            flush();

            expect(emitted).toEqual([{ folderId: 'invoices/', permission: 'READ' }]);
        }));

        // The pane applies whatever answer arrives, so an overtaken reveal answering for
        // a folder the user has already left would gate the new folder on the old level.
        it('stays silent when a newer reveal has overtaken it', fakeAsync(() => {
            const stalled = new Subject<ExplorerItem[]>();
            let chainCalls = 0;
            s3.ancestors.mockImplementation((sd: ConnectionScope, folderId: string) => ++chainCalls === 1
                ? stalled.asObservable()
                : of([folderItem(sd, ''), folderItem(sd, folderId)]));
            stubFolders({ '': ['reports/', 'media/'] });
            const emitted: {
                folderId: string;
            }[] = [];
            component.folderResolved.subscribe(resolved => emitted.push(resolved as {
                folderId: string;
            }));

            setInputs(SD, 'reports/');
            flush();
            setInputs(SD, 'media/');
            flush();
            expect(emitted.map(e => e.folderId), 'precondition: the newer reveal answered').toEqual(['media/']);

            stalled.next([folderItem(SD, ''), folderItem(SD, 'reports/')]);
            stalled.complete();
            flush();

            expect(emitted.map(e => e.folderId)).toEqual(['media/']);
        }));

        // The drop gate reads destinationPermission, not the row's item, so an unbound input
        // here would silently resolve the connection maximum and accept a refused drop.
        it('gives a node drop area the level held inside that folder', fakeAsync(() => {
            s3.listItems.mockReturnValue(of(listing([
                { id: 'reports/', parentId: '', name: 'reports', displayPath: 'reports/',
                    isFolder: true, extension: '', permission: 'READ' },
            ] as ExplorerItem[])));
            setInputs(SD);
            flush();
            fixture.detectChanges();

            const node = fixture.debugElement.queryAll(By.directive(FileDropAreaDirective))
                .find(de => (de.nativeElement as HTMLElement).dataset['testid']
                === 'folder-node-reports');
            expect(node, 'the folder node must have rendered').toBeTruthy();

            expect(node.injector.get(FileDropAreaDirective).destinationPermission).toBe('READ');
        }));

        // Exercises the real production path (loadChildren), not just itemFor's mapping —
        // a wrong field name in loadChildren would pass the two tests above unnoticed.
        it('carries a permission from a listing row onto the tree node loadChildren builds', fakeAsync(() => {
            s3.listItems.mockReturnValue(of(listing([
                { id: 'reports/', parentId: '', name: 'reports', displayPath: 'reports/',
                    isFolder: true, extension: '', permission: 'READ' },
            ] as ExplorerItem[])));
            setInputs(SD);
            flush();

            const reports = component.nodes[0].children!.find(c => c.data!.id === 'reports/')!;
            expect(reports.data!.permission).toBe('READ');
        }));
    });

    describe('places beside the root', () => {
        const PC: ConnectionScope = { connectionId: 'this-pc', rootId: 'home', connector: 'disk' };
        const PLACES = [
            { rootId: 'home', label: 'Home' }, { rootId: 'pictures', label: 'Pictures' },
            { rootId: 'drive-c', label: 'Drive C:' },
        ];

        function open(sd: ConnectionScope, places = PLACES): void {
            fixture.componentRef.setInput('places', places);
            setInputs(sd);
            flush();
        }

        it('lists the other roots beside the open one, in their order, listing none of them', fakeAsync(() => {
            stubFolders({ '': ['docs/'] });
            open(PC);
            expect(component.nodes.map(node => node.label)).toEqual(['Home', 'Pictures', 'Drive C:']);
            expect(component.nodes[0].children!.map(child => child.label)).toEqual(['docs']);
            expect(component.nodes[1].children).toEqual([]);
            expect(rootListCalls()).toBe(1);
            fixture.detectChanges();
            const el = fixture.nativeElement as HTMLElement;
            expect(el.querySelector('[data-testid="folder-place-drive-c"] .sv-icon-hard-drive')).not.toBeNull();
            // A place takes no drop and has no menu: neither would reach the root on screen.
            expect(el.querySelector('[data-testid="folder-place-pictures"] [data-testid^="folder-row-menu"]')).toBeNull();
            expect(el.querySelector('[data-testid="folder-place-pictures"]')!.closest('[appfiledroparea]')).toBeNull();
        }));

        it('keeps the open root where the order puts it', fakeAsync(() => {
            stubFolders({ '': ['Windows/'] });
            open({ ...PC, rootId: 'drive-c' });
            expect(component.nodes.map(node => node.label)).toEqual(['Home', 'Pictures', 'Drive C:']);
            expect(component.nodes[2].children!.map(child => child.label)).toEqual(['Windows']);
            expect(component.nodes[0].children).toEqual([]);
        }));

        it('switches to a place picked or expanded, and lists nothing of it itself', fakeAsync(() => {
            stubFolders({ '': ['docs/'] });
            open(PC);
            const picked: string[] = [];
            const folders: string[] = [];
            component.switchPlace.subscribe(rootId => picked.push(rootId));
            component.selectFolder.subscribe(({ folderId }) => folders.push(folderId));
            component.onSelect({ node: component.nodes[1] } as any);
            component.nodes[2].expanded = true; // PrimeNG sets this before it emits onNodeExpand
            void component.onExpand({ node: component.nodes[2] } as any);
            flush();
            expect(picked).toEqual(['pictures', 'drive-c']);
            expect(folders).toEqual([]);
            expect(component.nodes[2].expanded).toBe(false);
            // The open folder keeps its highlight until the pane moves.
            expect(component.selected).toBe(component.nodes[0]);
            expect(rootListCalls()).toBe(1);
        }));

        it('takes in a new place without listing the root again', fakeAsync(() => {
            stubFolders({ '': ['docs/'] });
            open(PC);
            const root = component.nodes[0];
            fixture.componentRef.setInput('places', [...PLACES, { rootId: 'pin-abc', label: 'Projects' }]);
            fixture.detectChanges();
            expect(component.nodes.map(node => node.label)).toEqual(['Home', 'Pictures', 'Drive C:', 'Projects']);
            expect(component.nodes[0]).toBe(root);
            expect(rootListCalls()).toBe(1);
        }));

        it('is the open root alone where the places do not name it', fakeAsync(() => {
            stubFolders({ '': ['docs/'] });
            open(SD);
            expect(component.nodes.map(node => node.data!.id)).toEqual([toAbsoluteKey(SD, '')]);
        }));
    });
});
