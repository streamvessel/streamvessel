import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CheckboxModule } from 'primeng/checkbox';
import { TableCheckbox, TableHeaderCheckbox } from 'primeng/table';

/*
 * PrimeNG's table checkboxes with a name of our own: each needs one that says what it selects,
 * or axe counts it as an unnamed control, and PrimeNG's fallback is a bare "Row Selected".
 *
 * Each extends the PrimeNG class, so selecting stays theirs (the table's selection, keys,
 * events, rowSelectable, the header's all-or-none), and takes a required `label` for its
 * `ariaLabel`. The templates are PrimeNG 21's without the icon templates, which no table here
 * supplies, so the theme and e2e selectors (`.p-checkbox`, `.p-checkbox-box`) see the same markup.
 */

/** A row's checkbox in a selectable `p-table`. */
@Component({
    selector: 'app-row-checkbox',
    standalone: true,
    imports: [FormsModule, CheckboxModule],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <p-checkbox [(ngModel)]="checked" [binary]="true" (onChange)="onClick($event)" [required]="required()"
                    [disabled]="disabled()" [inputId]="inputId()" [name]="name()" [ariaLabel]="label" />`,
})
export class RowCheckboxComponent extends TableCheckbox {
    /** What ticking this row selects: "Select report.pdf". */
    @Input({ required: true }) label!: string;
}

/** The header's select-all checkbox in a selectable `p-table`. */
@Component({
    selector: 'app-all-rows-checkbox',
    standalone: true,
    imports: [FormsModule, CheckboxModule],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <p-checkbox [(ngModel)]="checked" (onChange)="onClick($event)" [binary]="true" [disabled]="isDisabled()"
                    [inputId]="inputId()" [name]="name()" [ariaLabel]="label" />`,
})
export class AllRowsCheckboxComponent extends TableHeaderCheckbox {
    /** What ticking it selects: "Select all files". */
    @Input({ required: true }) label!: string;
}
