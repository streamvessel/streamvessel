import { Component, ChangeDetectionStrategy } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TableModule } from 'primeng/table';
import { AllRowsCheckboxComponent, RowCheckboxComponent } from './table-checkbox.component';

interface Row {
    id: string;
    name: string;
    busy?: boolean;
}

@Component({
    standalone: true,
    imports: [TableModule, RowCheckboxComponent, AllRowsCheckboxComponent],
    changeDetection: ChangeDetectionStrategy.Eager,
    template: `
        <p-table [value]="rows" dataKey="id" [(selection)]="selection">
            <ng-template pTemplate="header">
                <tr><th><app-all-rows-checkbox label="Select all files"></app-all-rows-checkbox></th></tr>
            </ng-template>
            <ng-template pTemplate="body" let-row>
                <tr><td><app-row-checkbox [value]="row" [disabled]="row.busy" [label]="'Select ' + row.name"></app-row-checkbox></td></tr>
            </ng-template>
        </p-table>`,
})
class HostComponent {
    rows: Row[] = [{ id: 'a', name: 'a.txt' }, { id: 'b', name: 'b.txt' }];
    selection: Row[] = [];
}

describe('RowCheckboxComponent / AllRowsCheckboxComponent', () => {
    function render(rows?: Row[]) {
        const fixture = TestBed.createComponent(HostComponent);
        if (rows) {
            fixture.componentInstance.rows = rows;
        }
        fixture.detectChanges();
        const el = fixture.nativeElement as HTMLElement;
        const rowInputs = () => Array.from(el.querySelectorAll<HTMLInputElement>('app-row-checkbox input'));
        const allInput = () => el.querySelector<HTMLInputElement>('app-all-rows-checkbox input')!;
        const click = (selector: string, index = 0) => {
            el.querySelectorAll<HTMLElement>(`${selector} .p-checkbox-input`)[index].click();
            fixture.detectChanges();
        };
        return { fixture, rowInputs, allInput, click };
    }

    // PrimeNG's own boxes rewrite their aria-label on every selection change, to "Row
    // Selected" or "All items selected" whatever the box shows.
    it('keeps each row\'s name through a click, and selects the row', async () => {
        const { fixture, rowInputs, click } = render();
        // ngModel writes a checkbox's first value a microtask after render; a click before
        // that write is undone by it.
        await fixture.whenStable();
        expect(rowInputs().map(i => i.getAttribute('aria-label'))).toEqual(['Select a.txt', 'Select b.txt']);

        click('app-row-checkbox', 1);
        await fixture.whenStable();
        fixture.detectChanges();

        expect(fixture.componentInstance.selection.map(r => r.id)).toEqual(['b']);
        expect(rowInputs()[1].checked).toBe(true);
        expect(rowInputs().map(i => i.getAttribute('aria-label'))).toEqual(['Select a.txt', 'Select b.txt']);
    });

    it('selects every row from the header, and keeps its name', async () => {
        const { fixture, rowInputs, allInput, click } = render();
        await fixture.whenStable();
        expect(allInput().getAttribute('aria-label')).toBe('Select all files');

        click('app-all-rows-checkbox');
        await fixture.whenStable();
        fixture.detectChanges();

        expect(fixture.componentInstance.selection.map(r => r.id)).toEqual(['a', 'b']);
        expect(allInput().checked).toBe(true);
        expect(rowInputs().every(i => i.checked)).toBe(true);
        expect(allInput().getAttribute('aria-label')).toBe('Select all files');
    });

    it('leaves a disabled row unselected', () => {
        const { fixture, rowInputs, click } = render([{ id: 'a', name: 'a.txt', busy: true }]);

        click('app-row-checkbox');

        expect(fixture.componentInstance.selection).toEqual([]);
        expect(rowInputs()[0].disabled).toBe(true);
    });
});
