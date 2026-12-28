import { Component, ChangeDetectionStrategy } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ClipboardService } from '../../../service/clipboard.service';

export interface AutomationSecretData {
    value: string;
    kind: 'secret' | 'header';
    /** After a rotate: when the old secret stops working. */
    previousValidUntil?: string | null;
    /** Shown right after creating the automation. */
    justCreated?: boolean;
}

/** Shows a secret or header value with Copy. */
@Component({
    selector: 'app-automation-secret',
    imports: [ButtonModule, DatePipe],
    template: `
        @if (data.justCreated) {
            <p class="mt-0 line-height-3">Put this secret in your app, so it can check that each file comes from StreamVessel.</p>
        }
        <div class="flex align-items-center gap-2">
            <code class="secret-value" data-testid="automation-secret-value">{{ data.value }}</code>
            <button pButton type="button" label="Copy" class="p-button-sm" (click)="copy()"></button>
        </div>
        @if (data.previousValidUntil) {
            <p class="text-sm line-height-3 mt-3">
                Your old secret keeps working until {{ data.previousValidUntil | date: 'd MMM, HH:mm' }}, so you have time to put
                the new one in your app.
            </p>
        }
        <p class="text-500 text-sm line-height-3">
            @if (data.kind === 'secret') {
                Keep it private: anyone with this secret can send your app fake files. Viewing it is recorded in the
                automation's activity.
            } @else {
                Keep it private: anyone with this header can call your app as StreamVessel. Viewing it is recorded in the
                automation's activity.
            }
        </p>
        <div class="flex justify-content-end mt-3">
            <button pButton type="button" label="Done" (click)="ref.close()" data-testid="automation-secret-done"></button>
        </div>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['../automations.scss']
})
export class AutomationSecretComponent {
    readonly data: AutomationSecretData;

    constructor(public ref: DynamicDialogRef, config: DynamicDialogConfig<AutomationSecretData>,
                private clipboard: ClipboardService) {
        this.data = config.data!;
    }

    copy(): void {
        void this.clipboard.copy(this.data.value, this.data.kind === 'secret' ? 'Secret copied' : 'Header copied');
    }
}
