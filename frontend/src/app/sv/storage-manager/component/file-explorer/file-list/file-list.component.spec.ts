import { NO_ERRORS_SCHEMA } from '@angular/core';
import type { MockedObject } from 'vitest';
import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { TableModule } from 'primeng/table';
import { AllRowsCheckboxComponent, RowCheckboxComponent } from '../../../../common/components/table-checkbox/table-checkbox.component';
import { NgxFilesizeModule } from 'ngx-filesize';
import { FileListComponent } from './file-list.component';
import { ExplorerItem, parentOf } from '../../../common/explorer-item';
import { ConnectionScope } from '../../../common/connection-scope';
import { AnalyticsService } from '../../../../../service/analytics.service';
import { EntryIconComponent } from '../../../common/entry-icon/entry-icon.component';
import { refuseTransfer } from '../../../common/transfer-guards';
import { RowActionRevealDirective } from '../../../../common/directives/row-action-reveal.directive';
import { MessageService } from 'primeng/api';
import { FileDropAreaDirective } from '../../../../common/directives/file-drop-area/file-drop-area.directive';
import { ExistingFileDrop } from '../../../../common/directives/file-drop-area/dropped-files';
import { osFileDragEvent, typedDragEvent } from '../../../../common/directives/file-drop-area/testing/drag-events';
import { LayoutService } from '../../../../../layout/service/app.layout.service';
import { PlacePermission } from '../../../common/access-level';
import { CurrentRowDirective } from '../../../common/keyboard/current-row/current-row.directive';
import { SkipTabDirective } from '../../../common/keyboard/skip-tab.directive';
import { ListingStatusComponent } from '../../listing-status/listing-status.component';
import { ButtonModule } from 'primeng/button';
import { NewBucketOffers } from '../../../service/new-bucket-offers';
import { ConnectorRegistry } from '../../../connectors/connector-registry.service';
import { fakeConnector } from '../../../connectors/testing/fake-connector';
import { fakeRegistry } from '../../../connectors/testing/fake-registry';
import { spyObj } from '../../../../../../testing/spy-obj';

const folder: ExplorerItem = { id: 'a/', parentId: parentOf('a/'), displayPath: 'a/', name: 'a', isFolder: true, extension: '' };
const file: ExplorerItem = { id: 'b.txt', parentId: parentOf('b.txt'), displayPath: 'b.txt', name: 'b.txt', isFolder: false, extension: 'txt', size: 1, lastModified: '2026-01-01T00:00:00Z' };

/** The component's only dependency, so every describe below needs this same module. */
async function configureFileListTestBed(analyticsService: MockedObject<AnalyticsService>): Promise<void> {
    await TestBed.configureTestingModule({
        schemas: [NO_ERRORS_SCHEMA],
        declarations: [FileListComponent, ListingStatusComponent, EntryIconComponent, RowActionRevealDirective, CurrentRowDirective, SkipTabDirective],
        imports: [TableModule, ButtonModule, NgxFilesizeModule, RowCheckboxComponent, AllRowsCheckboxComponent],
        providers: [
            { provide: AnalyticsService, useValue: analyticsService },
            { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
        ],
    }).compileComponents();
}

describe('FileListComponent', () => {
    let fixture: ComponentFixture<FileListComponent>;
    let component: FileListComponent;

    beforeEach(async () => {
        await configureFileListTestBed(spyObj<AnalyticsService>('AnalyticsService', ['trackSort']));
        fixture = TestBed.createComponent(FileListComponent);
        component = fixture.componentInstance;
    });

    it('emits openFolder on double-click of a folder row', () => {
        const seen: ExplorerItem[] = [];
        component.openFolder.subscribe(r => seen.push(r));
        component.onRowDblClick(folder);
        expect(seen).toEqual([folder]);
    });

    it('emits openFile on double-click of a file row', () => {
        const seen: ExplorerItem[] = [];
        component.openFile.subscribe(r => seen.push(r));
        component.onRowDblClick(file);
        expect(seen).toEqual([file]);
    });

    it('renders a non-item parent row and emits its opaque id on double-click', () => {
        const seen: string[] = [];
        component.openParent.subscribe(id => seen.push(id));
        component.scrollHeight = '400px';
        component.parentFolderId = 'parent-opaque-id';
        component.rows = [file];

        fixture.detectChanges();

        const row = (fixture.nativeElement as HTMLElement)
            .querySelector('[data-testid="file-list-parent"]') as HTMLElement;
        expect(row).not.toBeNull();
        // "..." on screen, "Parent folder" to a screen reader.
        const cell = row.querySelector('[title="Parent folder"]') as HTMLElement;
        expect(cell.querySelector('[aria-hidden="true"]')?.textContent).toBe('...');
        expect(cell.querySelector('.p-sr-only')?.textContent).toBe('Parent folder');
        expect(row.querySelector('.p-checkbox')).toBeNull();

        row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        expect(seen).toEqual(['parent-opaque-id']);
    });

    it('renders and opens the empty-string S3 bucket root from a top-level folder', () => {
        const seen: string[] = [];
        component.openParent.subscribe(id => seen.push(id));
        component.scrollHeight = '400px';
        component.parentFolderId = '';
        component.rows = [file];

        fixture.detectChanges();

        const row = (fixture.nativeElement as HTMLElement)
            .querySelector('[data-testid="file-list-parent"]') as HTMLElement;
        expect(row).not.toBeNull();
        row.dispatchEvent(new MouseEvent('dblclick'));
        expect(seen).toEqual(['']);
    });

    it('does not render parent navigation at a non-empty scoped root', () => {
        component.scrollHeight = '400px';
        component.parentFolderId = null;
        component.rows = [file];

        fixture.detectChanges();

        expect((fixture.nativeElement as HTMLElement)
            .querySelector('[data-testid="file-list-parent"]')).toBeNull();
    });

    it('keeps parent navigation available in an empty nested folder', () => {
        component.scrollHeight = '400px';
        component.parentFolderId = 'root-id';
        component.rows = [];

        fixture.detectChanges();

        const host = fixture.nativeElement as HTMLElement;
        expect(host.querySelector('[data-testid="file-list-parent"]')).not.toBeNull();
        expect(host.querySelectorAll('[data-testid="file-list-empty"]').length).toBe(1);
    });

    it('says why a folder that failed to load is empty, keeping the way back', () => {
        component.scrollHeight = '400px';
        component.parentFolderId = 'root-id';
        component.rows = [];
        component.loadError = { cause: 'network', title: 'Could not reach the storage', detail: 'Check it.' };

        fixture.detectChanges();

        const host = fixture.nativeElement as HTMLElement;
        expect(host.querySelector('[data-testid="file-list-load-error"]')?.textContent)
            .toContain('Could not reach the storage');
        expect(host.querySelector('[data-testid="file-list-empty"]'), 'not an empty folder').toBeNull();
        expect(host.querySelector('[data-testid="file-list-parent"]')).not.toBeNull();
    });

    it('retries the listing from the failure it shows', () => {
        component.scrollHeight = '400px';
        component.rows = [];
        component.storageDescriptor = { connectionId: 'c1', rootId: 'bucket' };
        component.loadError = { cause: 'network', title: 'Could not reach the storage', detail: 'Check it.' };
        const retry = vi.fn();
        component.retry.subscribe(retry);
        fixture.detectChanges();

        (fixture.nativeElement as HTMLElement)
            .querySelector<HTMLButtonElement>('[data-testid="file-list-retry"] button')!.click();

        expect(retry).toHaveBeenCalledTimes(1);
    });

    it('propagates selection changes', () => {
        const seen: ExplorerItem[][] = [];
        component.selectionChange.subscribe(r => seen.push(r));
        component.onSelectionChange([file]);
        expect(component.selection).toEqual([file]);
        expect(seen).toEqual([[file]]);
    });

    // Drives PrimeNG's own select-all, which is where the parent row would join the
    // selection: it concatenates frozenValue and then filters through rowSelectable.
    it('leaves the parent row out of a select-all', () => {
        const seen: ExplorerItem[][] = [];
        component.selectionChange.subscribe(r => seen.push(r));
        component.scrollHeight = '400px';
        component.parentFolderId = '';
        component.rows = [file];
        fixture.detectChanges();

        (fixture.nativeElement as HTMLElement)
            .querySelector<HTMLElement>('app-all-rows-checkbox .p-checkbox-input')!.click();

        expect(seen).toEqual([[file]]);
    });

    describe('row icons', () => {

        // [virtualScroll] with scrollHeight='flex' resolves to zero height in a bare
        // fixture and renders no rows; a px scrollHeight sizes the viewport directly.
        function renderRows(): HTMLElement {
            component.scrollHeight = '400px';
            component.rows = [folder, file];
            fixture.detectChanges();
            return fixture.nativeElement as HTMLElement;
        }

        it('renders both rows', () => {
            const el = renderRows();

            expect(el.querySelector('[data-testid="file-row-a"]')).toBeTruthy();
            expect(el.querySelector('[data-testid="file-row-b.txt"]')).toBeTruthy();
        });

        // Without this, dropping the binding renders a raw ISO string with every test
        // still green.
        it('renders a file row date through compactDate(), and leaves a folder row blank', () => {
            const el = renderRows();

            const fileDate = el.querySelector('[data-testid="file-row-b.txt"]')!
                // td order: checkbox, name, size, DATE, actions.
                .querySelectorAll('td')[3]?.textContent?.trim();
            // The form is locale-dependent, so assert the shape rather than the literal:
            // it must have been formatted, i.e. no longer the ISO string it came from.
            expect(fileDate).toBeTruthy();
            expect(fileDate).not.toContain('T');
            expect(fileDate).not.toBe(file.lastModified);

            const folderDate = el.querySelector('[data-testid="file-row-a"]')!
                // td order: checkbox, name, size, DATE, actions.
                .querySelectorAll('td')[3]?.textContent?.trim();
            expect(folderDate).toBe('');
        });

        it('renders the filled svg folder on a folder row', () => {
            const row = renderRows().querySelector('[data-testid="file-row-a"]')!;

            expect(row.querySelector('app-entry-icon svg')).toBeTruthy();
        });

        it('renders the mapped font glyph on a file row', () => {
            const row = renderRows().querySelector('[data-testid="file-row-b.txt"]')!;

            expect(row.querySelector('app-entry-icon i.pi.pi-align-left.text-bluegray-600')).toBeTruthy();
        });

        it('right-aligns Size, and carries the exact bytes and the full date in tooltips', () => {
            component.scrollHeight = '400px';
            component.rows = [{ ...file, size: 328745 }];
            fixture.detectChanges();
            const row = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="file-row-b.txt"]')!;
            const size = row.querySelector<HTMLElement>('[data-testid="size-cell"]')!;
            const modified = row.querySelector<HTMLElement>('[data-testid="modified-cell"]')!;

            expect(size.textContent!.trim()).toBe('328.75 kB');
            expect(getComputedStyle(size).textAlign).toBe('right');
            expect(getComputedStyle(size).fontVariantNumeric).toBe('tabular-nums');
            expect(size.title).toBe(`${(328745).toLocaleString()} bytes`);
            expect(modified.title).toContain('2026');
            expect(modified.title.length).toBeGreaterThan(modified.textContent!.trim().length);
        });

        describe('on a phone (twoLine)', () => {
            function renderTwoLine(): HTMLElement {
                component.twoLine = true;
                component.parentFolderId = '';
                return renderRows();
            }

            it('drops the Size and Modified columns from the header and the rows', () => {
                const el = renderTwoLine();

                expect(el.querySelector('[data-testid="file-list-sort-size"]')).toBeNull();
                expect(el.querySelector('[data-testid="file-list-sort-lastModified"]')).toBeNull();
                expect(el.querySelectorAll('thead th').length).toBe(3);
                expect(el.querySelectorAll('[data-testid="file-row-b.txt"] td').length, 'row cells must match the header count').toBe(3);
                expect(el.querySelectorAll('[data-testid="file-list-parent"] td').length).toBe(3);
            });

            it('puts "size · date" under a file name, and nothing under a folder', () => {
                const el = renderTwoLine();
                const meta = el.querySelector('[data-testid="file-row-b.txt"] [data-testid="name-cell-meta"]')!;

                expect(meta.textContent!.trim()).toMatch(/^1 B · \S/);
                expect(el.querySelector('[data-testid="file-row-a"] [data-testid="name-cell-meta"]')).toBeNull();
                expect(fixture.nativeElement.classList).toContain('two-line');
            });

            it('declares Name the whole row rather than measuring', () => {
                renderTwoLine();

                expect(component.columnWidths?.name).toBe('calc(100% - 6rem)');
            });
        });

        it('renders no Type column and ends on the action gutter', () => {
            const el = renderRows();

            expect(el.querySelector('[data-testid="file-list-sort-extension"]')).toBeNull();
            expect(el.querySelector('[data-testid="file-list-actions"]')).not.toBeNull();
            expect(el.querySelector('thead th:last-child')!.getAttribute('data-testid')).toBe('file-list-actions');
            expect(el.querySelectorAll('thead th').length).toBe(5);
            // A row cell with no header above it shifts nothing visibly, so the header
            // count alone would not catch a stray <td> left behind.
            expect(el.querySelectorAll('[data-testid="file-row-b.txt"] td').length, 'row cells must match the header count').toBe(5);
            expect(el.querySelector('[data-testid="file-row-menu-b.txt"]')).not.toBeNull();
        });

        // Karma loads no theme, so these tokens are undefined and every declaration
        // drops at computed-value time — the fixture supplies them.
        it('paints a selected row with the fill, the text colour and the leading bar', () => {
            const el = fixture.nativeElement as HTMLElement;
            el.style.setProperty('--highlight-bg', 'rgb(238, 242, 255)');
            el.style.setProperty('--highlight-text-color', 'rgb(67, 56, 202)');
            el.style.setProperty('--primary-color', 'rgb(99, 102, 241)');
            component.selection = [file];
            const cells = renderRows().querySelectorAll('[data-testid="file-row-b.txt"] td');

            expect(getComputedStyle(cells[0]).backgroundColor).toBe('rgb(238, 242, 255)');
            expect(getComputedStyle(cells[0]).color).toBe('rgb(67, 56, 202)');
            expect(getComputedStyle(cells[0]).boxShadow).toBe('rgb(99, 102, 241) 2px 0px 0px 0px inset');
            // The bar is a leading edge, not a border on every cell.
            expect(getComputedStyle(cells[1]).boxShadow, 'the second cell').toBe('none');
        });

        // The highlight was an inset outline, which a browser paints under the element's
        // own children — the opaque header covered the top edge and only three sides
        // showed. A border cannot be painted over. Width as well as colour: a zero-width
        // border would satisfy a colour-only check while rendering nothing.
        it('reserves a border on every side and colours all four on drag-over', () => {
            const el = fixture.nativeElement as HTMLElement;
            el.style.setProperty('--primary-color', 'rgb(99, 102, 241)');
            const table = renderRows().querySelector('p-table') as HTMLElement;
            const sides = ['Top', 'Right', 'Bottom', 'Left'];
            const colours = () => sides.map(side => getComputedStyle(table)[`border${side}Color`]);
            const widths = () => sides.map(side => getComputedStyle(table)[`border${side}Width`]);

            expect(widths(), 'reserved at rest').toEqual(['2px', '2px', '2px', '2px']);
            expect(colours(), 'invisible at rest').toEqual(['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);

            table.classList.add('drag-over');

            expect(widths(), 'still reserved').toEqual(['2px', '2px', '2px', '2px']);
            expect(colours(), 'the top edge is the one that used to be hidden').toEqual(['rgb(99, 102, 241)', 'rgb(99, 102, 241)', 'rgb(99, 102, 241)', 'rgb(99, 102, 241)']);
        });

        // The one write path no direct onSelectionChange() call exercises: PrimeNG's
        // own writeback from a checkbox click, which must reach the selection setter.
        it('picks up a selection made through the row checkbox', () => {
            const seen: ExplorerItem[][] = [];
            component.selectionChange.subscribe(r => seen.push(r));
            const el = renderRows();

            (el.querySelector('[data-testid="file-row-b.txt"] .p-checkbox-input') as HTMLElement).click();
            fixture.detectChanges();

            expect(seen[seen.length - 1]).toEqual([file]);
            expect(component.selection).toEqual([file]);
            expect(component.isSelected(file), 'the id set').toBe(true);
            expect(el.querySelector('[data-testid="file-row-b.txt"]')!.classList).toContain('is-selected');

            // Unticking takes PrimeNG's other branch; a set left stale there keeps the
            // row painted after the checkbox has cleared.
            (el.querySelector('[data-testid="file-row-b.txt"] .p-checkbox-input') as HTMLElement).click();
            fixture.detectChanges();

            expect(component.selection).toEqual([]);
            expect(component.isSelected(file), 'the id set after unticking').toBe(false);
            expect(el.querySelector('[data-testid="file-row-b.txt"]')!.classList).not.toContain('is-selected');
        });

        it('leaves an unselected row unpainted', () => {
            const el = fixture.nativeElement as HTMLElement;
            el.style.setProperty('--highlight-bg', 'rgb(238, 242, 255)');
            el.style.setProperty('--primary-color', 'rgb(99, 102, 241)');
            component.selection = [file];
            const td = renderRows().querySelector('[data-testid="file-row-a"] td')!;

            expect(getComputedStyle(td).backgroundColor).toBe('rgba(0, 0, 0, 0)');
            expect(getComputedStyle(td).boxShadow).toBe('none');
        });
    });

    describe('item menu triggers', () => {

        function menuEvents(): {
            event: MouseEvent;
            item: ExplorerItem;
        }[] {
            const seen: {
                event: MouseEvent;
                item: ExplorerItem;
            }[] = [];
            component.itemMenu.subscribe(e => seen.push(e));
            return seen;
        }

        it('emits itemMenu from the kebab without retargeting selection', () => {
            component.onSelectionChange([folder, file]);
            const seen = menuEvents();
            component.onKebab(new MouseEvent('click'), file);

            expect(seen.map(e => e.item)).toEqual([file]);
            expect(component.selection).toEqual([folder, file]);
        });

        it('stops the kebab click from reaching row interactions', () => {
            const event = new MouseEvent('click', { bubbles: true });
            const stop = vi.spyOn(event, 'stopPropagation').mockImplementation(() => undefined);
            component.onKebab(event, file);
            expect(stop).toHaveBeenCalled();
        });

        it('resolves a folder row as its own drop target', () => {
            expect(component.dropTargetFor(folder)).toBe('a/');
        });

        // A file row is no longer a destination at all — see the drop-gate describe,
        // which has the directive declared and asserts it passes the drag through.
    });
});

describe('FileListComponent sorting', () => {
    let component: FileListComponent;

    beforeEach(async () => {
        await configureFileListTestBed(spyObj<AnalyticsService>('AnalyticsService', ['trackSort']));
        component = TestBed.createComponent(FileListComponent).componentInstance;
    });

    const dir = (name: string): ExplorerItem => ({
        id: `${name}/`, parentId: parentOf(`${name}/`), displayPath: `${name}/`,
        name, isFolder: true, extension: ''
    });
    const doc = (name: string, size: number): ExplorerItem => ({ id: name, parentId: parentOf(name), displayPath: name, name, isFolder: false, extension: 'txt', size, lastModified: '2026-01-01T00:00:00Z' });

    it('groups folders ahead of files when sorting by size ascending', () => {
        const data = [doc('big.txt', 900), dir('zeta'), doc('small.txt', 1), dir('alpha')];
        component.onSort({ data, field: 'size', order: 1 } as any);
        expect(data.map(r => r.name)).toEqual(['alpha', 'zeta', 'small.txt', 'big.txt']);
    });

    it('moves folders to the bottom, still A-Z, when sorting by size descending', () => {
        const data = [doc('small.txt', 1), dir('zeta'), doc('big.txt', 900), dir('alpha')];
        component.onSort({ data, field: 'size', order: -1 } as any);
        expect(data.map(r => r.name)).toEqual(['big.txt', 'small.txt', 'alpha', 'zeta']);
    });

    // A folder row carries size: undefined; subtracting it used to yield NaN.
    it('does not produce a NaN-unstable order for size-less folder rows', () => {
        const data = [dir('b'), doc('f.txt', 5), dir('a')];
        component.onSort({ data, field: 'size', order: 1 } as any);
        expect(data.map(r => r.name)).toEqual(['a', 'b', 'f.txt']);
    });

    it('sorts in place so PrimeNG sees the same array reference', () => {
        const data = [doc('b.txt', 2), doc('a.txt', 1)];
        const original = data;
        component.onSort({ data, field: 'name', order: 1 } as any);
        expect(data).toBe(original);
        expect(data.map(r => r.name)).toEqual(['a.txt', 'b.txt']);
    });

    it('tolerates a sort event with no data', () => {
        expect(() => component.onSort({ field: 'name', order: 1 } as any)).not.toThrow();
    });

    // A repository opens on its code: the connector's rank is only the default. A first
    // click on Name sorts by name, ascending, as it does on a bucket, where the default
    // already is name-ascending and a first click changes nothing.
    it('hands a ranked listing to name order, ascending, on a first click of Name', () => {
        const fixture = TestBed.createComponent(FileListComponent);
        const list = fixture.componentInstance;
        const el = fixture.nativeElement as HTMLElement;
        const names = () => [...el.querySelectorAll('tr[data-testid^="file-row-"]')]
            .map(tr => tr.getAttribute('data-testid')!.replace('file-row-', ''));
        list.scrollHeight = '400px';
        list.parentFolderId = '';
        list.rows = [{ ...dir('code'), rank: 0 }, { ...dir('releases'), rank: 1 }, { ...dir('artifacts'), rank: 2 }];
        fixture.detectChanges();
        expect(names()).toEqual(['code', 'releases', 'artifacts']);

        el.querySelector<HTMLElement>('[data-testid="file-list-sort-name"]')!.click();
        fixture.detectChanges();

        expect(names()).toEqual(['artifacts', 'code', 'releases']);
    });
});

describe('FileListComponent sort analytics', () => {
    let component: FileListComponent;
    let analyticsService: MockedObject<AnalyticsService>;

    beforeEach(async () => {
        analyticsService = spyObj<AnalyticsService>('AnalyticsService', ['trackSort']);
        await configureFileListTestBed(analyticsService);
        component = TestBed.createComponent(FileListComponent).componentInstance;
    });

    it('tracks a sort when the user clicks a column header', () => {
        component.onSortClick('size');
        expect(analyticsService.trackSort).toHaveBeenCalledWith('size');
    });

    // PrimeNG re-emits sortFunction on every value change (folder navigation,
    // refresh, and twice at init), so tracking here would massively over-report.
    it('does not track when the table re-applies the sort programmatically', () => {
        component.onSort({ data: [], field: 'name', order: 1 } as any);
        expect(analyticsService.trackSort).not.toHaveBeenCalled();
    });
});

describe('FileListComponent drop targets on a scoped connection', () => {
    let fixture: ComponentFixture<FileListComponent>;
    let component: FileListComponent;

    const sub: ExplorerItem = {
        id: 'team/docs/reports/sub/', parentId: 'team/docs/reports/',
        displayPath: 'reports/sub/', name: 'sub', isFolder: true, extension: '',
    };
    const leaf: ExplorerItem = {
        id: 'team/docs/reports/a.txt', parentId: 'team/docs/reports/',
        displayPath: 'reports/a.txt', name: 'a.txt', isFolder: false, extension: 'txt',
    };

    beforeEach(async () => {
        await configureFileListTestBed(spyObj<AnalyticsService>('AnalyticsService', ['trackSort']));
        fixture = TestBed.createComponent(FileListComponent);
        component = fixture.componentInstance;
        component.currentFolderId = 'team/docs/reports/';
        component.currentAncestorIds = ['team/docs/', 'team/docs/reports/'];
        component.rows = [sub, leaf];
    });

    it('returns an absolute id for the folder a drop lands in', () => {
        expect(component.dropTargetFor(sub)).toBe('team/docs/reports/sub/');
    });

    // A file row resolves to no chain at all now, which is what keeps its inert
    // binding from ever describing a destination.
    it('gives a file row no drop chain', () => {
        expect(component.dropTargetPathFor(leaf)).toEqual([]);
    });

    // Three deep with 'reports' in the middle: a guard comparing only the chain's
    // LAST element would allow this.
    it('refuses a folder dropped onto a subfolder row inside itself', () => {
        const reports: ExplorerItem = {
            id: 'team/docs/reports/', parentId: 'team/docs/',
            displayPath: 'reports/', name: 'reports', isFolder: true, extension: '',
        };

        expect(component.dropTargetPathFor(sub))
            .toEqual(['team/docs/', 'team/docs/reports/', 'team/docs/reports/sub/']);
        expect(refuseTransfer(reports, component.dropTargetPathFor(sub))).not.toBeNull();
    });
});

/**
 * ResizeObserver delivers before paint, and the list re-measures a frame after that:
 * three frames cover both.
 */
function settleResizeObserver(): Promise<void> {
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    return frame().then(frame).then(frame);
}

// PrimeNG reads its own resize helper on mouseup, so a drag needs a real move
// between press and release; dx = 0 is the bare click.
function dragNameDivider(host: HTMLElement, dx: number): void {
    const resizer = host.querySelector('[data-testid="file-list-sort-name"] .p-datatable-column-resizer') as HTMLElement;
    const box = resizer.getBoundingClientRect();
    const x = Math.round(box.left + box.width / 2);
    const y = Math.round(box.top + box.height / 2);
    resizer.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x, clientY: y }));
    if (dx !== 0) {
        document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x + dx, clientY: y }));
    }
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
}

/** The `!important` px widths a drag pins into document.head, scoped to this table. */
function pinnedColumnRules(host: HTMLElement): number {
    const id = (host.querySelector('table.p-datatable-table') as HTMLElement).id;
    return Array.from(document.head.querySelectorAll('style'))
        .filter(el => el.innerHTML.includes(`#${id}`)).length;
}

describe('FileListComponent column geometry', () => {
    let fixture: ComponentFixture<FileListComponent>;
    let component: FileListComponent;

    beforeEach(async () => {
        await configureFileListTestBed(spyObj<AnalyticsService>('AnalyticsService', ['trackSort']));
        fixture = TestBed.createComponent(FileListComponent);
        component = fixture.componentInstance;
    });

    // The two name regimes the defect was measured in.
    const NAME_REGIMES: [
        string,
        ExplorerItem[]
    ][] = [
        ['short names', [folder, file]],
        ['mid-length names', [folder, { ...file, name: 'quarterly-report-000-fy.txt' }]],
    ];

    // A name long enough that the list, held to its columns, is still wider than the
    // 700px the resize tests shrink to: under that cap a narrower pane changes nothing.
    const WIDE_ROWS: ExplorerItem[] = [folder, { ...file, name: 'w'.repeat(70) + '.txt' }];

    function renderSized(rows: ExplorerItem[] = [folder, file]): HTMLElement {
        const host = fixture.nativeElement as HTMLElement;
        // display:block first: the host is an inline element and ignores width, which
        // would leave the table sized to the Karma window instead.
        host.style.display = 'block';
        host.style.width = '1400px';
        component.scrollHeight = '400px';
        component.rows = rows;
        fixture.detectChanges();
        return host;
    }

    // The action gutter is an output, never an input. Measuring five columns
    // instead of four trips the arity guard, toColumnWidths returns null, and the
    // table silently falls back to table-layout: auto with every other test green.
    it('measures the four content columns and not the action gutter', () => {
        renderSized();

        expect(component.columnWidths, 'an unexpected measured column would make toColumnWidths return null').not.toBeNull();
    });

    // PrimeNG gives the frozen tbody `p-datatable-tbody` too and emits it before the
    // scrolling one, so an unscoped selector finds the parent row and the "nothing
    // rendered yet" guard passes on navigation chrome alone.
    it('does not measure the parent row while the listing is unrendered', () => {
        const host = fixture.nativeElement as HTMLElement;
        host.style.display = 'block';
        host.style.width = '1400px';
        component.parentFolderId = '';
        component.rows = [folder, file];
        fixture.detectChanges();

        expect(host.querySelector('[data-testid="file-list-parent"]'), 'precondition: the parent row must render').not.toBeNull();
        expect(host.querySelector('[data-testid="file-row-b.txt"]'), 'precondition: the listing must not have rendered').toBeNull();
        expect((component as any).measureColumnContent()).toBeNull();
    });

    // Rendered geometry, driven off the component's OWN measurement: the whole
    // defect lives in the measure -> compute -> render path, and assigning
    // columnWidths directly skips the half of it that was wrong. Reads laid-out
    // widths, not the returned strings, because under table-layout: fixed a
    // shortfall is redistributed and a correct-looking string still stretches.
    NAME_REGIMES.forEach(([regime, rows]) => it(`sizes every column to its content and ends the list there, with ${regime}`, () => {
        const host = renderSized(rows);

        const widthOf = (selector: string) => (host.querySelector(selector) as HTMLElement).getBoundingClientRect().width;

        expect(component.columnWidths, 'the component must have measured itself').not.toBeNull();

        // Hard pixel bounds: against a share of the constant under test, a runaway
        // constant passes.
        expect(widthOf('[data-testid="file-list-sort-name"]')).toBeLessThan(300);
        expect(widthOf('[data-testid="file-list-sort-size"]')).toBeLessThan(200);
        expect(widthOf('[data-testid="file-list-sort-lastModified"]')).toBeLessThan(240);
        // The 1400px pane has room to spare, and the list leaves it rather than
        // trailing blank row across it.
        expect(component.fittedWidth, 'the list must be held to its columns').not.toBeNull();
        expect(host.getBoundingClientRect().width).toBeLessThan(800);
        // Read against the header, not the declared string: the columns must still
        // fill the table, with the action gutter last and flush to its edge.
        const table = (host.querySelector('table') as HTMLElement).getBoundingClientRect();
        const actions = (host.querySelector('[data-testid="file-list-actions"]') as HTMLElement).getBoundingClientRect();
        expect(actions.right).toBeCloseTo(table.right, 0);
    }));

    // Only content decides the cap, so a long name the pane cannot hold leaves the
    // list uncapped at the pane's width, with Name taking what the metadata leaves.
    it('fills the pane, uncapped, when the columns need more than it has', () => {
        const host = renderSized([folder, { ...file, name: 'n'.repeat(400) + '.txt' }]);

        expect(component.fittedWidth).toBeNull();
        expect(host.getBoundingClientRect().width).toBeCloseTo(1400, 0);
    });

    // The host is pinned by its cap, so it does not resize when spliced rows overflow the
    // scroller: the scrollbar then comes out of the table, cutting the names that set its width.
    it('re-fits the list when spliced rows bring a scrollbar', () => {
        const long = { ...file, id: 'long.txt', name: 'long-name-that-sets-the-column.txt' };
        const host = renderSized([folder, long]);
        const label = () => host.querySelector('[data-testid="file-row-long-name-that-sets-the-column.txt"] .name-cell-label') as HTMLElement;
        const container = () => (host.querySelector('table') as HTMLElement).parentElement!;
        expect(component.fittedWidth, 'precondition: the list starts held to its columns').not.toBeNull();
        const before = container().clientWidth;

        component.rows = [...component.rows,
            ...Array.from({ length: 100 }, (_, i) => ({ ...file, id: `f${i}.txt`, name: `f${i}.txt` }))];
        fixture.detectChanges();

        expect(container().clientWidth, 'the table keeps its room beside the scrollbar').toBeCloseTo(before, -1);
        expect(label().scrollWidth).toBeLessThanOrEqual(label().clientWidth);
    });

    // Otherwise a pane dragged wider keeps the list at the width it was squeezed to.
    it('widens the list again when its pane grows back past a long name', async () => {
        const long = { ...file, name: 'n'.repeat(120) + '.txt' };
        const host = renderSized([folder, long]);
        const capped = host.getBoundingClientRect().width;
        expect(component.fittedWidth, 'precondition: the list starts held to its columns').not.toBeNull();

        host.style.width = '500px';
        await settleResizeObserver();
        fixture.detectChanges();
        expect(component.fittedWidth, 'a squeezed list is uncapped').toBeNull();

        host.style.width = '1400px';
        await settleResizeObserver();
        fixture.detectChanges();

        expect(host.getBoundingClientRect().width).toBeCloseTo(capped, 0);
    });

    // The declared widths are percentages of the width they were measured at, so
    // applying one pane's output at another pane's width re-scales every column and
    // the content sizing is gone. Halving the pane is the sharp direction: the
    // metadata columns fall under the widths their own content needs.
    it('re-derives its column widths when the pane changes width', async () => {
        const host = renderSized(WIDE_ROWS);
        const headerWidth = (testid: string) => (host.querySelector(`[data-testid="${testid}"]`) as HTMLElement).getBoundingClientRect().width;

        const sizeAt1400 = headerWidth('file-list-sort-size');
        const modifiedAt1400 = headerWidth('file-list-sort-lastModified');
        expect(sizeAt1400, 'precondition: the first measurement must have landed').toBeGreaterThan(20);

        host.style.width = '700px';
        await settleResizeObserver();
        fixture.detectChanges();

        expect((host.querySelector('table') as HTMLElement).getBoundingClientRect().width, 'control: the pane must actually have halved').toBeLessThan(760);
        // Content widths do not change with the pane, so the columns must not either.
        expect(headerWidth('file-list-sort-size')).toBeCloseTo(sizeAt1400, 0);
        expect(headerWidth('file-list-sort-lastModified')).toBeCloseTo(modifiedAt1400, 0);
    });

    // A drag writes `!important` px widths for every column; re-measuring under them
    // reads the dragged widths back as if they were content.
    it('leaves a dragged column alone when the pane changes width', async () => {
        const host = renderSized(WIDE_ROWS);
        // The containing block the declared percentages resolve against — not the
        // table, which the drag has pinned wider than its container.
        const paneWidth = () => (host.querySelector('table') as HTMLElement).parentElement!.clientWidth;
        const declared = component.columnWidths;
        const before = paneWidth();
        dragNameDivider(host, -60);

        host.style.width = '700px';
        await settleResizeObserver();

        // Otherwise an observer that never fired reads as a respected drag.
        expect(paneWidth(), 'control: the pane must actually have narrowed').toBeLessThan(before - 100);
        expect(component.columnWidths).toBe(declared);
    });

    // Otherwise a folder of long names keeps the widths of the folder you left,
    // with its own names ellipsised.
    it('re-measures for a new listing, and forgets the drag with it', async () => {
        const host = renderSized(WIDE_ROWS);
        const headerWidth = (testid: string) => (host.querySelector(`[data-testid="${testid}"]`) as HTMLElement).getBoundingClientRect().width;
        const sizeAt1400 = headerWidth('file-list-sort-size');
        const modifiedAt1400 = headerWidth('file-list-sort-lastModified');
        dragNameDivider(host, -60);

        component.rows = [folder, { ...file, name: 'a'.repeat(120) + '.txt' }];
        component.listingId = 2;
        fixture.detectChanges();

        expect(component.columnWidths, 'the new listing must be measured').not.toBeNull();
        expect(headerWidth('file-list-sort-name'), 'a long name must widen Name').toBeGreaterThan(400);

        // The drag has to be forgotten with it, and only a resize shows that: the new
        // listing is measured either way, but a surviving latch refuses to redo it.
        host.style.width = '700px';
        await settleResizeObserver();
        fixture.detectChanges();

        expect((host.querySelector('table') as HTMLElement).getBoundingClientRect().width, 'control: the pane must actually have halved').toBeLessThan(760);
        expect(headerWidth('file-list-sort-size')).toBeCloseTo(sizeAt1400, 0);
        expect(headerWidth('file-list-sort-lastModified')).toBeCloseTo(modifiedAt1400, 0);
    });

    // Size sat at x=795 at a bucket's root and x=668 in a folder of short names, because
    // each folder's list was fitted to that folder's names alone.
    it('keeps the width an earlier folder of the same storage needed', () => {
        component.listingId = 1;
        const host = renderSized([folder, { ...file, name: 'q'.repeat(60) + '.txt' }]);
        const wide = host.getBoundingClientRect().width;
        const sizeAt = () => (host.querySelector('[data-testid="file-list-sort-size"]') as HTMLElement)
            .getBoundingClientRect().left;
        const sizeBefore = sizeAt();

        component.currentFolderId = 'short/';
        component.rows = [{ ...file, id: 'short/a.txt', name: 'a.txt' }];
        component.listingId = 2;
        fixture.detectChanges();

        expect(host.getBoundingClientRect().width).toBeCloseTo(wide, 0);
        expect(sizeAt()).toBeCloseTo(sizeBefore, 0);
    });

    it('fits the columns afresh in another storage', () => {
        const scope = (rootId: string) => ({ connectionId: 'c', rootId }) as ConnectionScope;
        component.storageDescriptor = scope('one');
        component.listingId = 1;
        const host = renderSized([folder, { ...file, name: 'q'.repeat(60) + '.txt' }]);
        const wide = host.getBoundingClientRect().width;

        component.storageDescriptor = scope('two');
        component.rows = [{ ...file, id: 'a.txt', name: 'a.txt' }];
        component.listingId = 2;
        fixture.detectChanges();

        expect(host.getBoundingClientRect().width).toBeLessThan(wide - 20);
    });

    // The px pins outrank the percentages declared for the new listing, so without
    // this the folder you open renders in the columns of the one you left.
    it('drops the pinned column widths when the listing is replaced', () => {
        const host = renderSized();
        dragNameDivider(host, -60);
        expect(pinnedColumnRules(host), 'precondition: the drag must have pinned the columns').toBe(1);

        component.rows = [folder, { ...file, name: 'c.txt' }];
        component.listingId = 2;
        fixture.detectChanges();

        expect(pinnedColumnRules(host)).toBe(0);
    });

    // An upload or a copy splices one row per object into the listing on screen. A
    // re-measure per row is a forced layout each, a table that sits on auto layout for a
    // frame whenever the scroller has not rendered yet, and columns that jump with every
    // file: measured at 300 files, 12 such frames and half the frame rate.
    it('keeps its column widths when a row is spliced into the same listing', () => {
        renderSized();
        const declared = component.columnWidths;
        expect(declared, 'precondition: the first listing is measured').not.toBeNull();
        const reset = vi.spyOn(component as any, 'resetColumnWidths');

        component.rows = [...component.rows, { ...file, id: 'z.txt', name: 'z.txt' }];
        fixture.detectChanges();

        expect(reset).not.toHaveBeenCalled();
        expect(component.columnWidths).toBe(declared);
    });

    // The one exception: a row the declared Name column cannot hold widens it, once and
    // without a pass back through auto layout. Kept as measured, an upload of one long
    // name into a folder of short ones sat cut until the folder was listed again.
    it('widens a column for a spliced row that does not fit it', () => {
        const host = renderSized();
        const nameWidth = () => (host.querySelector('[data-testid="file-list-sort-name"]') as HTMLElement)
            .getBoundingClientRect().width;
        const before = nameWidth();
        const reset = vi.spyOn(component as any, 'resetColumnWidths');

        component.rows = [...component.rows, { ...file, id: 'z.txt', name: 'z'.repeat(80) + '.txt' }];
        fixture.detectChanges();

        expect(reset).not.toHaveBeenCalled();
        expect(component.columnWidths, 'the widths must stay declared').not.toBeNull();
        expect(nameWidth()).toBeGreaterThan(before + 100);
    });

    // A mousedown and mouseup with no movement between them reaches onColResize too:
    // PrimeNG seeds its helper at the press point, so the delta is a rounding
    // fraction — the half-pixel offset here is what makes it non-zero — and every
    // column is pinned by the time the event arrives.
    it('ignores a click on a column divider that moved nothing', async () => {
        const host = renderSized(WIDE_ROWS);
        host.style.marginLeft = '0.5px';
        const headerWidth = (testid: string) => (host.querySelector(`[data-testid="${testid}"]`) as HTMLElement).getBoundingClientRect().width;
        const sizeAt1400 = headerWidth('file-list-sort-size');

        dragNameDivider(host, 0);

        expect(pinnedColumnRules(host), 'the pins PrimeNG wrote for a click must be removed').toBe(0);

        host.style.width = '700px';
        await settleResizeObserver();
        fixture.detectChanges();

        expect((host.querySelector('table') as HTMLElement).getBoundingClientRect().width, 'control: the pane must actually have halved').toBeLessThan(760);
        expect(headerWidth('file-list-sort-size')).toBeCloseTo(sizeAt1400, 0);
    });

    // Nothing else calls the measurement back, so the listing would sit on
    // table-layout: auto until some unrelated change-detection pass came along.
    it('retries a re-measure that lands on an unrendered listing', async () => {
        const host = renderSized(WIDE_ROWS);
        const measure = vi.spyOn(component as any, 'measureColumnContent').mockReturnValue(null);

        host.style.width = '700px';
        await settleResizeObserver();

        expect(component.columnWidths, 'precondition: the re-measure must have found nothing to measure').toBeNull();

        measure.mockReset();
        await settleResizeObserver();

        expect(component.columnWidths).not.toBeNull();
    });
});

// Greyed rather than hidden, so a read-only folder reads as read-only instead of as a
// folder with no upload feature.
describe('FileListComponent empty-folder message', () => {
    let fixture: ComponentFixture<FileListComponent>;
    let component: FileListComponent;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            schemas: [NO_ERRORS_SCHEMA],
            declarations: [FileListComponent, ListingStatusComponent, EntryIconComponent, RowActionRevealDirective, FileDropAreaDirective, CurrentRowDirective, SkipTabDirective],
            imports: [TableModule, ButtonModule, NgxFilesizeModule, RowCheckboxComponent, AllRowsCheckboxComponent],
            providers: [
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort']) },
                { provide: LayoutService, useValue: { config: { colorScheme: 'light' } } },
                // FileDropAreaDirective reports a refused drop through AppMessagesService.
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
            ],
        }).compileComponents();
        fixture = TestBed.createComponent(FileListComponent);
        component = fixture.componentInstance;
        component.scrollHeight = '400px';
        component.rows = [];
        component.storageDescriptor = { connectionId: 'c1', rootId: 'bucket' };
    });

    const el = (testid: string): HTMLElement => fixture.nativeElement.querySelector(`[data-testid="${testid}"]`);

    // A connection with no buckets yet opens on no bucket, where an upload has nowhere to go.
    it('says no bucket is open, and offers no upload, when there is none', () => {
        component.storageDescriptor = { connectionId: 'c1', rootId: '' };
        component.folderPermission = 'FULL';
        fixture.detectChanges();

        expect(el('file-list-no-bucket')).not.toBeNull();
        expect(el('file-list-empty-upload')).toBeNull();
    });

    it('offers a first bucket where the selector says the connection has none', () => {
        const open = vi.fn();
        TestBed.inject(NewBucketOffers).offer('c1', {}, open);
        component.storageDescriptor = { connectionId: 'c1', rootId: '' };
        fixture.detectChanges();

        expect(el('no-buckets-yet')?.textContent).toContain('no buckets yet');
        expect(el('file-list-no-bucket')).toBeNull();
        el('create-first-bucket').click();
        expect(open).toHaveBeenCalled();
    });

    // T9: "No bucket is open." under a toast read as a connection with nothing in it.
    it('says why no bucket is open where the bucket list failed, and retries that list', () => {
        const retry = vi.fn();
        const listRetry = vi.fn();
        component.retry.subscribe(listRetry);
        TestBed.inject(NewBucketOffers).fail('c1', {}, { cause: 'network', title: 'Could not reach the storage', detail: 'Check it.' }, retry);
        component.storageDescriptor = { connectionId: 'c1', rootId: '' };
        fixture.detectChanges();

        expect(el('file-list-load-error')?.textContent).toContain('Could not reach the storage');
        expect(el('file-list-no-bucket')).toBeNull();
        el('file-list-retry').querySelector('button')!.click();
        expect(retry).toHaveBeenCalledTimes(1);
        expect(listRetry).not.toHaveBeenCalled();
    });

    it('offers the upload link where the folder accepts writes', () => {
        component.connectionPermission = 'READ';
        component.folderPermission = 'FULL';
        fixture.detectChanges();

        expect(el('file-list-empty-upload')).not.toBeNull();
        expect(el('file-list-empty-readonly')).toBeNull();
    });

    // Zoom and Webex rows are FULL so they can be trashed; the connector still never writes.
    it('offers Refresh, not an upload, where the connector never writes', () => {
        const retry = vi.fn();
        component.retry.subscribe(retry);
        component.folderPermission = 'FULL';
        component.neverWritten = true;
        fixture.detectChanges();

        expect(el('file-list-empty-upload')).toBeNull();
        el('file-list-empty-refresh').querySelector('button')!.click();
        expect(retry).toHaveBeenCalledTimes(1);
    });

    it('explains the folder instead of offering an upload it would refuse', () => {
        component.connectionPermission = 'FULL';
        component.folderPermission = 'READ';
        component.denyReason = 'You have read only access to reports/';
        fixture.detectChanges();

        expect(el('file-list-empty-upload')).toBeNull();
        expect(el('file-list-empty-readonly').textContent.trim())
            .toBe('You have read only access to reports/');
    });
});

describe('FileListComponent drop targets', () => {
    let fixture: ComponentFixture<FileListComponent>;
    let component: FileListComponent;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            schemas: [NO_ERRORS_SCHEMA],
            declarations: [FileListComponent, ListingStatusComponent, EntryIconComponent, RowActionRevealDirective, FileDropAreaDirective, CurrentRowDirective, SkipTabDirective],
            imports: [TableModule, ButtonModule, NgxFilesizeModule, RowCheckboxComponent, AllRowsCheckboxComponent],
            providers: [
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort']) },
                { provide: LayoutService, useValue: { config: { colorScheme: 'light' } } },
                // FileDropAreaDirective reports a refused drop through AppMessagesService.
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
            ],
        }).compileComponents();
        fixture = TestBed.createComponent(FileListComponent);
        component = fixture.componentInstance;
        // [virtualScroll] with scrollHeight='flex' resolves to zero height in a bare
        // fixture and renders nothing at all.
        component.scrollHeight = '400px';
        component.storageDescriptor = { connectionId: 'c', rootId: 'b' };
    });

    it('gives every row the storage it belongs to', () => {
        component.rows = [folder, file];
        fixture.detectChanges();

        const areas = fixture.debugElement.queryAll(By.directive(FileDropAreaDirective));
        expect(areas.length, 'rows must have rendered').toBeGreaterThan(0);
        areas.forEach(area => expect(area.injector.get(FileDropAreaDirective).storageDescriptor)
            .toEqual({ connectionId: 'c', rootId: 'b' }));
    });

    it('accepts a dropped item on the empty-folder row', () => {
        component.rows = [];
        component.currentFolderId = 'empty/';
        component.currentAncestorIds = ['', 'empty/'];
        fixture.detectChanges();

        const area = fixture.debugElement.query(By.directive(FileDropAreaDirective));
        expect(area, 'the empty row must be a drop area').not.toBeNull();
        const directive = area.injector.get(FileDropAreaDirective);
        expect(directive.dropTargetPath).toEqual(['', 'empty/']);

        const seen: unknown[] = [];
        component.copyMoveDrop.subscribe(event => seen.push(event));
        const drop: ExistingFileDrop = {
            handle: { sourceItem: file, action: 'copy' },
            source: { connectionId: 'x', rootId: 'y' },
        };
        directive.existingFileDrop.emit(drop);

        expect(seen).toEqual([{ drop, targetKey: 'empty/' }]);
    });
});

// The empty row stands for the folder itself and carries no item. Resolving the connection
// maximum there accepted an upload into a read-only folder that the toolbar and the
// read-only hint both refused — same folder, two answers.
describe('FileListComponent empty-folder drop gate', () => {
    let fixture: ComponentFixture<FileListComponent>;
    let component: FileListComponent;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            schemas: [NO_ERRORS_SCHEMA],
            declarations: [FileListComponent, ListingStatusComponent, EntryIconComponent, RowActionRevealDirective, FileDropAreaDirective, CurrentRowDirective, SkipTabDirective],
            imports: [TableModule, ButtonModule, NgxFilesizeModule, RowCheckboxComponent, AllRowsCheckboxComponent],
            providers: [
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort']) },
                { provide: LayoutService, useValue: { config: { colorScheme: 'light' } } },
                // FileDropAreaDirective reports a refused drop through AppMessagesService.
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                // ...and asks the connector whether it takes writes at all.
                { provide: ConnectorRegistry, useValue: fakeRegistry(fakeConnector()) },
            ],
        }).compileComponents();
        fixture = TestBed.createComponent(FileListComponent);
        component = fixture.componentInstance;
        component.scrollHeight = '400px';
        component.storageDescriptor = { connectionId: 'c', rootId: 'b' };
        component.rows = [];
        component.currentFolderId = 'invoices/';
        component.currentAncestorIds = ['', 'invoices/'];
    });

    function emptyRowDropArea(): FileDropAreaDirective {
        fixture.detectChanges();
        const area = fixture.debugElement.query(By.directive(FileDropAreaDirective));
        expect(area, 'the empty row must be a drop area').not.toBeNull();
        return area.injector.get(FileDropAreaDirective);
    }

    it('shows no drop cursor over a read-only folder inside a writable connection', () => {
        component.connectionPermission = 'FULL';
        component.folderPermission = 'READ';

        const event = osFileDragEvent('dragover');
        emptyRowDropArea().onNodeDragOver(event);

        expect(event.dataTransfer.dropEffect).toBe('none');
    });

    it('shows a drop cursor where the folder carries no level of its own', () => {
        component.connectionPermission = 'FULL';
        component.folderPermission = undefined;

        const event = osFileDragEvent('dragover');
        emptyRowDropArea().onNodeDragOver(event);

        expect(event.dataTransfer.dropEffect).not.toBe('none');
    });

    it('emits no upload for an OS-file drop into a read-only folder', () => {
        component.connectionPermission = 'FULL';
        component.folderPermission = 'READ';
        const emitted = vi.fn();
        component.uploadDrop.subscribe(emitted);
        const directive = emptyRowDropArea();

        fakeAsync(() => {
            directive.onNodeDrop(osFileDragEvent('drop'));
            tick(200);
        })();

        expect(emitted).not.toHaveBeenCalled();
    });

    it('emits the upload for an OS-file drop into a folder the connection allows', () => {
        component.connectionPermission = 'FULL';
        component.folderPermission = undefined;
        const emitted = vi.fn();
        component.uploadDrop.subscribe(emitted);
        const directive = emptyRowDropArea();

        fakeAsync(() => {
            directive.onNodeDrop(osFileDragEvent('drop'));
            tick(200);
        })();

        expect(emitted).toHaveBeenCalledTimes(1);
        expect(vi.mocked(emitted).mock.lastCall[0].targetKey).toBe('invoices/');
    });
});

// A file row is a drag source only: it passes the drag to the surface behind, which
// resolves the folder the file sits in. A folder row is a destination in its own right.
describe('FileListComponent file-row drop gate', () => {
    let fixture: ComponentFixture<FileListComponent>;
    let component: FileListComponent;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            schemas: [NO_ERRORS_SCHEMA],
            declarations: [FileListComponent, ListingStatusComponent, EntryIconComponent, RowActionRevealDirective, FileDropAreaDirective, CurrentRowDirective, SkipTabDirective],
            imports: [TableModule, ButtonModule, NgxFilesizeModule, RowCheckboxComponent, AllRowsCheckboxComponent],
            providers: [
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSort']) },
                { provide: LayoutService, useValue: { config: { colorScheme: 'light' } } },
                // FileDropAreaDirective reports a refused drop through AppMessagesService.
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
            ],
        }).compileComponents();
        fixture = TestBed.createComponent(FileListComponent);
        component = fixture.componentInstance;
        component.scrollHeight = '400px';
        component.storageDescriptor = { connectionId: 'c', rootId: 'b' };
        component.currentFolderId = 'invoices/';
        component.currentAncestorIds = ['', 'invoices/'];
        component.connectionPermission = 'FULL';
    });

    const rowAt = (name: string, isFolder: boolean, permission: PlacePermission): ExplorerItem => isFolder
        ? { id: `invoices/${name}/`, parentId: 'invoices/', displayPath: name, name,
            isFolder: true, extension: '', permission }
        // size and lastModified are not decoration: the row renders through the filesize
        // and date pipes, and filesize throws on undefined.
        : { id: `invoices/${name}`, parentId: 'invoices/', displayPath: name, name,
            isFolder: false, extension: 'txt', size: 1,
            lastModified: '2026-01-01T00:00:00Z', permission };

    function dropAreaOn(name: string): FileDropAreaDirective {
        fixture.detectChanges();
        const area = fixture.debugElement.queryAll(By.directive(FileDropAreaDirective))
            .find(a => (a.nativeElement as HTMLElement).getAttribute('data-testid') === `file-row-${name}`);
        expect(area, `row ${name} must render as a drop area`).toBeTruthy();
        return area.injector.get(FileDropAreaDirective);
    }

    function dropEffectOver(name: string): string {
        const event = typedDragEvent('dragover', ['Files']);
        dropAreaOn(name).onNodeDragOver(event);
        return event.dataTransfer.dropEffect;
    }

    it('does not accept a drop on a file row, but still renders as a drag source', () => {
        component.rows = [rowAt('open.txt', false, 'FULL')];
        const area = dropAreaOn('open.txt');

        expect(area.acceptsDrop, 'not a destination').toBe(false);
        expect(area.item, 'still a drag source').toBeTruthy();
    });

    it('still accepts a drop on a folder row', () => {
        component.rows = [rowAt('archive', true, 'FULL')];

        expect(dropAreaOn('archive').acceptsDrop).toBe(true);
    });

    // Leaving the effect untouched is what lets the surface behind set it.
    it('leaves the drop effect alone on a file row, whatever the levels', () => {
        component.folderPermission = 'READ';
        component.rows = [rowAt('open.txt', false, 'FULL')];

        expect(dropEffectOver('open.txt')).toBe('');
    });

    // The folder branch is unchanged: a folder row IS the destination, so its own level rules.
    it('keeps reading a folder row own level, which is where its drop lands', () => {
        component.folderPermission = 'FULL';
        component.rows = [rowAt('archive', true, 'READ')];

        expect(dropEffectOver('archive')).toBe('none');
    });
});

describe('FileListComponent keyboard', () => {
    let fixture: ComponentFixture<FileListComponent>;
    let component: FileListComponent;
    let table: HTMLTableElement;

    const other: ExplorerItem = { ...file, id: 'c.txt', parentId: parentOf('c.txt'), displayPath: 'c.txt', name: 'c.txt' };

    function press(key: string, init: KeyboardEventInit = {}): void {
        table.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
        fixture.detectChanges();
    }

    function currentName(): string | null {
        return table.querySelector('tr.is-current')?.getAttribute('data-row-id') ?? null;
    }

    beforeEach(async () => {
        await configureFileListTestBed(spyObj<AnalyticsService>('AnalyticsService', ['trackSort']));
        fixture = TestBed.createComponent(FileListComponent);
        component = fixture.componentInstance;
        component.scrollHeight = '400px';
        component.listingId = 1;
        component.currentFolderId = 'up/here/';
        component.storageDescriptor = { connectionId: 'c1', rootId: 'b' };
        component.parentFolderId = 'up/';
        component.rows = [folder, file, other];
        document.body.appendChild(fixture.nativeElement);
        fixture.detectChanges();
        table = fixture.nativeElement.querySelector('table[data-keyboard-list]');
        table.focus();
    });

    afterEach(() => (fixture.nativeElement as HTMLElement).remove());

    it('reports the current item, and none on the parent row', () => {
        expect(component.currentItem()).toBeNull();
        press('ArrowDown');
        expect(component.currentItem()).toBe(folder);
    });

    it('makes the table the focusable grid and takes checkboxes and ⋮ out of the Tab order', () => {
        expect(table.getAttribute('role')).toBe('grid');
        expect(table.tabIndex).toBe(0);
        const row = table.querySelector('[data-testid="file-row-b.txt"]')!;
        expect((row.querySelector('input[type="checkbox"]') as HTMLElement).tabIndex).toBe(-1);
        expect((row.querySelector('.row-kebab') as HTMLElement).tabIndex).toBe(-1);
    });

    it('keeps the checkbox out of the Tab order through later change detection', () => {
        fixture.detectChanges();
        const row = table.querySelector('[data-testid="file-row-b.txt"]')!;
        expect((row.querySelector('app-row-checkbox input') as HTMLElement).tabIndex).toBe(-1);
    });

    it('starts on the parent row and moves down into the listing', () => {
        expect(currentName()).toBe('up/');
        press('ArrowDown');
        expect(currentName()).toBe('a/');
    });

    it('opens a folder or the parent with Enter, and goes up with Backspace', () => {
        const parents: string[] = [];
        const folders: ExplorerItem[] = [];
        component.openParent.subscribe(id => parents.push(id));
        component.openFolder.subscribe(row => folders.push(row));
        press('Enter');
        press('ArrowDown');
        press('Enter');
        press('Backspace');
        expect(parents).toEqual(['up/', 'up/']);
        expect(folders).toEqual([folder]);
    });

    it('opens a file with Enter', () => {
        const files: ExplorerItem[] = [];
        component.openFile.subscribe(row => files.push(row));
        press('ArrowDown');
        press('ArrowDown');
        press('Enter');
        expect(files).toEqual([file]);
    });

    it('ticks with Space but never the parent row, and Escape clears', () => {
        const emitted: ExplorerItem[][] = [];
        component.selectionChange.subscribe(rows => emitted.push(rows));
        press(' ');
        expect(emitted).toEqual([]);
        press('ArrowDown');
        press(' ');
        press('ArrowDown', { shiftKey: true });
        expect(component.selection.map(r => r.id)).toEqual(['a/', 'b.txt']);
        expect(table.querySelector('[data-testid="file-row-b.txt"]')!.getAttribute('aria-selected')).toBe('true');
        press('Escape');
        expect(component.selection).toEqual([]);
    });

    it('starts from the top when another folder is listed', () => {
        press('End');
        component.listingId = 2;
        component.currentFolderId = 'elsewhere/';
        component.parentFolderId = null;
        component.rows = [file, other];
        fixture.detectChanges();
        expect(currentName()).toBe('b.txt');
    });

    it('starts from the top of the same folder on another connection', () => {
        press('End');
        component.listingId = 2;
        component.storageDescriptor = { connectionId: 'c2', rootId: 'b' };
        component.rows = [file, other];
        fixture.detectChanges();
        expect(currentName()).toBe('up/');
    });

    it('keeps the current row when the same folder is listed again', () => {
        press('End');
        component.listingId = 2;
        component.storageDescriptor = { connectionId: 'c1', rootId: 'b' };
        component.rows = [file, other];
        fixture.detectChanges();
        expect(currentName()).toBe('c.txt');
    });

    it('lands on the folder just left when its parent is listed', () => {
        const here: ExplorerItem = { ...folder, id: 'up/here/', parentId: 'up/', displayPath: 'here', name: 'here' };
        component.listingId = 2;
        component.currentFolderId = 'up/';
        component.parentFolderId = '';
        component.rows = [folder, file, here, other];
        fixture.detectChanges();
        expect(currentName()).toBe('up/here/');
    });

    it('lands on the folder that holds the one left after going up several levels', () => {
        const up: ExplorerItem = { ...folder, id: 'up/', parentId: '', displayPath: 'up', name: 'up' };
        component.listingId = 2;
        component.currentFolderId = '';
        component.parentFolderId = null;
        component.rows = [folder, up, file];
        fixture.detectChanges();
        expect(currentName()).toBe('up/');
    });

    it('lands on an archive\'s own row when leaving its contents', () => {
        component.listingId = 2;
        component.currentFolderId = 'up/a.zip!/';
        fixture.detectChanges();
        const zip: ExplorerItem = { ...file, id: 'up/a.zip', parentId: 'up/', displayPath: 'a.zip', name: 'a.zip' };
        component.listingId = 3;
        component.currentFolderId = 'up/';
        component.rows = [file, zip, other];
        fixture.detectChanges();
        expect(currentName()).toBe('up/a.zip');
    });

    // A search result located in another folder: the explorer names it as that folder's listing arrives.
    it('lands on the row it is told to with a new listing, not on the folder just left', () => {
        const here: ExplorerItem = { ...folder, id: 'up/here/', parentId: 'up/', displayPath: 'here', name: 'here' };
        component.listingId = 2;
        component.currentFolderId = 'up/';
        component.parentFolderId = '';
        component.rows = [folder, file, here, other];
        component.landOn(other.id);
        fixture.detectChanges();
        expect(currentName()).toBe(other.id);

        component.listingId = 3;
        component.currentFolderId = 'up/here/';
        component.parentFolderId = 'up/';
        component.rows = [file];
        fixture.detectChanges();
        component.listingId = 4;
        component.currentFolderId = 'up/';
        component.parentFolderId = '';
        component.rows = [folder, file, here, other];
        fixture.detectChanges();
        expect(currentName(), 'a landing is used once').toBe('up/here/');
    });

    it('lands on a row of the listing already on screen', () => {
        component.landOn(other.id);
        fixture.detectChanges();
        expect(currentName()).toBe(other.id);
    });

    it('selects a clicked row only, and a Shift+click range never takes the parent row', () => {
        const click = (id: string, init: MouseEventInit = {}) => {
            table.querySelector(`tr[data-row-id="${id}"] td:nth-child(2)`)!
                .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
            fixture.detectChanges();
        };
        click('b.txt');
        expect(component.selection.map(r => r.id)).toEqual(['b.txt']);
        expect(table.querySelector('[data-testid="file-row-b.txt"]')!.classList).toContain('is-selected');
        click('a/', { ctrlKey: true });
        expect(component.selection.map(r => r.id).sort()).toEqual(['a/', 'b.txt']);
        click('up/', { shiftKey: true });
        expect(component.selection.map(r => r.id)).toEqual(['a/']);
        click('up/');
        expect(component.selection).toEqual([]);
    });

    it('follows a re-sort', () => {
        press('ArrowDown');
        press('ArrowDown');
        expect(currentName()).toBe('b.txt');
        component.onSort({ data: component.rows, field: 'name', order: -1 } as any);
        fixture.detectChanges();
        press('ArrowDown');
        expect(currentName()).toBe('a/');
    });
});
