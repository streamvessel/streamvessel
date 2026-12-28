import { Component, ChangeDetectionStrategy } from '@angular/core';
import { ButtonModule } from 'primeng/button';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';

export interface AutomationConfirmData {
    message: string;
    /** Shown as a list under the message, e.g. the automations that will be deleted. */
    list?: string[];
    note?: string;
    acceptLabel: string;
    danger?: boolean;
}

/** Confirmation dialog; closes with true on accept. Works without a `<p-confirmDialog>` on the page. */
@Component({
    selector: 'app-automation-confirm',
    imports: [ButtonModule],
    changeDetection: ChangeDetectionStrategy.Eager,
    template: `
        <p class="mt-0 line-height-3" data-testid="automation-confirm-message">{{ data.message }}</p>
        @if (data.list?.length) {
            <ul class="mt-0 pl-4">
                @for (item of data.list; track $index) { <li>{{ item }}</li> }
            </ul>
        }
        @if (data.note) {
            <p class="text-500 text-sm line-height-3">{{ data.note }}</p>
        }
        <div class="flex justify-content-end gap-2 mt-3">
            <button pButton type="button" label="Cancel" class="p-button-text" (click)="ref.close(false)"></button>
            <button pButton type="button" [label]="data.acceptLabel" [class.p-button-danger]="data.danger"
                    data-testid="automation-confirm-accept" (click)="ref.close(true)"></button>
        </div>`
})
export class AutomationConfirmComponent {
    readonly data: AutomationConfirmData;

    constructor(public ref: DynamicDialogRef, config: DynamicDialogConfig<AutomationConfirmData>) {
        this.data = config.data!;
    }
}
