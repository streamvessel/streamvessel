import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { ButtonModule } from 'primeng/button';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { NgxFilesizeModule } from 'ngx-filesize';
import { of, Subject, throwError } from 'rxjs';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { Connector } from '../../connectors/connector';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { ListPage } from '../../service/dto/list-page';
import { DeleteConfirmDialogComponent } from './delete-confirm-dialog.component';
import { spyObj } from '../../../../../testing/spy-obj';

const item = (id: string): ExplorerItem => {
    const isFolder = id.endsWith('/');
    const path = id.replace(/\/$/, '');
    return { id, parentId: parentOf(id), name: path.split('/').pop(), displayPath: id, isFolder, extension: '' };
};
const page = (...files: [
    string,
    number
][]): ListPage => ({ files: files.map(([key, size]) => ({ key, size, bucket: 'b', lastModified: '' })) });

describe('DeleteConfirmDialogComponent', () => {
    let fixture: ComponentFixture<DeleteConfirmDialogComponent>;
    let ref: MockedObject<DynamicDialogRef>;
    let connector: MockedObject<Connector>;

    function open(items: ExplorerItem[], trashName?: string): HTMLElement {
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        TestBed.configureTestingModule({
            declarations: [DeleteConfirmDialogComponent],
            imports: [ButtonModule, NgxFilesizeModule, NoopAnimationsModule],
            providers: [
                { provide: DynamicDialogConfig, useValue: { data: { storageDescriptor: { connectionId: 'c', rootId: 'b' }, items, trashName } } },
                { provide: DynamicDialogRef, useValue: ref },
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
            ],
        });
        fixture = TestBed.createComponent(DeleteConfirmDialogComponent);
        fixture.detectChanges();
        return fixture.nativeElement;
    }

    const text = (el: HTMLElement, testId: string) => el.querySelector(`[data-testid="${testId}"]`)?.textContent.replace(/\s+/g, ' ').trim();

    beforeEach(() => {
        connector = fakeConnector();
    });

    it('names a lone file, says how long Undo lasts, and counts nothing', () => {
        const el = open([item('docs/a.txt')]);

        // The path, not the name: a search can list two files of one name.
        expect(text(el, 'delete-confirm-summary')).toBe("docs/a.txt will be deleted. You'll have 5 seconds to undo.");
        expect(connector.listPaged).not.toHaveBeenCalled();
        expect(el.querySelector('[data-testid="delete-confirm-tally"]')).toBeNull();
    });

    it('says where a trash-keeping connector moves things, and names the button so', () => {
        const el = open([item('docs/a.txt'), item('docs/b.txt')], 'the Zoom trash');

        expect(text(el, 'delete-confirm-summary'))
            .toBe("These 2 items will be moved to the Zoom trash. You'll have 5 seconds to undo.");
        expect(text(el, 'delete-confirm-accept')).toBe('Move to Zoom trash');
    });

    // Enter must never be the key that deletes.
    it('focuses Cancel', () => {
        const el = open([item('docs/a.txt')]);

        expect(document.activeElement).toBe(el.querySelector('[data-testid="delete-confirm-cancel"] button'));
    });

    it('counts what a folder holds across every page, markers left out', () => {
        connector.listPaged.mockReturnValue(of(page(['docs/', 0], ['docs/a', 1000]), page(['docs/b/c', 1000])));
        const el = open([item('docs/')]);

        expect(text(el, 'delete-confirm-summary')).toContain('docs and everything in it will be deleted');
        expect(text(el, 'delete-confirm-tally')).toBe('The folder holds 2 objects (2 kB).');
    });

    it('shows a running count while a large folder is still listing', () => {
        const pages = new Subject<ListPage>();
        connector.listPaged.mockReturnValue(pages);
        const el = open([item('docs/')]);

        pages.next(page(['docs/a', 1]));
        fixture.detectChanges();

        expect(text(el, 'delete-confirm-tally')).toBe('Counting what the folder holds… 1 so far');
    });

    it('counts a folder inside another selected folder once', () => {
        connector.listPaged.mockReturnValue(of(page(['docs/deep/a', 1000])));
        const el = open([item('docs/'), item('docs/deep/')]);

        expect(connector.listPaged).toHaveBeenCalledTimes(1);
        expect(text(el, 'delete-confirm-tally')).toBe('The folders hold 1 object (1 kB).');
    });

    it('stops counting past ten thousand objects and says so', () => {
        const big = Array.from({ length: 6000 }, (_, i): [
            string,
            number
        ] => [`docs/${i}`, 1]);
        const pages = new Subject<ListPage>();
        connector.listPaged.mockReturnValue(pages);
        const el = open([item('docs/')]);

        pages.next(page(...big));
        pages.next(page(...big));
        fixture.detectChanges();

        expect(pages.observed).toBe(false);
        expect(text(el, 'delete-confirm-tally')).toBe('The folder holds more than 12,000 objects (over 12 kB).');
    });

    it('shows no count where the folder cannot be listed', () => {
        connector.listPaged.mockReturnValue(throwError(() => new Error('nope')));
        const el = open([item('docs/')]);

        expect(el.querySelector('[data-testid="delete-confirm-tally"]')).toBeNull();
    });

    it('lists the first five of a selection, and how many more', () => {
        const el = open(['1', '2', '3', '4', '5', '6'].map(n => item(`${n}.txt`)));

        const listed = Array.from(el.querySelectorAll('[data-testid="delete-confirm-names"] li'))
            .map(li => li.textContent.trim());
        expect(listed).toEqual(['1.txt', '2.txt', '3.txt', '4.txt', '5.txt', 'and 1 more']);
    });

    it('answers true on Delete and false on Cancel', () => {
        const el = open([item('a.txt')]);

        (el.querySelector('[data-testid="delete-confirm-accept"] button') as HTMLButtonElement).click();
        expect(ref.close).toHaveBeenCalledWith(true);
        (el.querySelector('[data-testid="delete-confirm-cancel"] button') as HTMLButtonElement).click();
        expect(ref.close).toHaveBeenCalledWith(false);
    });
});
