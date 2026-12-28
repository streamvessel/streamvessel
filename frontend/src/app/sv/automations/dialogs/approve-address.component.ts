import { Component, ChangeDetectionStrategy } from '@angular/core';
import { Observable } from 'rxjs';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { Automation } from '../automation';
import { AutomationApiService } from '../automation-api.service';
import { automationErrorText } from '../automation-errors';
import { folderText, originOf } from '../automation-wording';

export type ApproveOutcome = 'approved' | 'deleted';

/**
 * Approves the address of an automation an app set up. The user must type the host, because
 * whoever runs it can download every file the automation sends.
 */
@Component({
    selector: 'app-approve-address',
    imports: [FormsModule, ButtonModule, InputTextModule],
    templateUrl: './approve-address.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['../automations.scss']
})
export class ApproveAddressComponent {
    readonly automation: Automation;
    typed = '';
    busy: ApproveOutcome | null = null;
    error = '';

    constructor(public ref: DynamicDialogRef, config: DynamicDialogConfig<{ automation: Automation }>,
                private api: AutomationApiService) {
        this.automation = config.data!.automation;
    }

    get host(): string { return this.automation.targetHost; }
    get setUpBy(): string { return originOf(this.automation).badge; }
    get folder(): string {
        const a = this.automation;
        return `${a.connectionName ?? 'Connection'} · ${folderText(a)}`;
    }
    get matches(): boolean { return this.typed.trim().toLowerCase() === this.host.toLowerCase(); }

    approve(): void {
        if (!this.matches || this.busy) return;
        this.run('approved', this.api.approveAddress(this.host, this.typed.trim()));
    }

    deleteAutomation(): void {
        if (this.busy) return;
        this.run('deleted', this.api.delete(this.automation.id));
    }

    private run(outcome: ApproveOutcome, call: Observable<unknown>): void {
        this.busy = outcome;
        this.error = '';
        call.subscribe({
            next: () => this.ref.close(outcome),
            error: (error: unknown) => {
                this.busy = null;
                this.error = automationErrorText(error, outcome === 'approved'
                    ? "The address couldn't be approved" : "The automation couldn't be deleted");
            }
        });
    }
}
