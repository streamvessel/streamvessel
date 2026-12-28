import { Component, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { SECRET_PATTERN } from '../automation';
import { AutomationApiService } from '../automation-api.service';
import { automationErrorText } from '../automation-errors';

/** "Use my own": replaces the signing secret immediately. */
@Component({
    selector: 'app-automation-own-secret',
    imports: [FormsModule, ButtonModule, InputTextModule],
    changeDetection: ChangeDetectionStrategy.Eager,
    template: `
        <form (ngSubmit)="save()">
            <label for="automation-set-secret" class="block mb-1">Your secret</label>
            <input id="automation-set-secret" name="secret" pInputText class="w-full" [(ngModel)]="secret"
                   placeholder="whsec_…" autocomplete="off" data-testid="automation-set-secret">
            <small class="block mt-1" [class.p-error]="tried && !valid" [class.text-500]="!tried || valid">
                whsec_ followed by the base64 of 24 to 64 random bytes. It replaces the current secret at once,
                so put it in your app first.
            </small>
            @if (error) { <small class="block p-error mt-2">{{ error }}</small> }
            <div class="flex justify-content-end gap-2 mt-3">
                <button pButton type="button" label="Cancel" class="p-button-text" (click)="ref.close(false)"></button>
                <button pButton type="submit" label="Use this secret" [loading]="saving" [disabled]="saving"></button>
            </div>
        </form>`
})
export class AutomationOwnSecretComponent {
    secret = '';
    tried = false;
    saving = false;
    error = '';
    private readonly id: string;

    constructor(public ref: DynamicDialogRef, config: DynamicDialogConfig<{ id: string }>,
                private api: AutomationApiService) {
        this.id = config.data!.id;
    }

    get valid(): boolean { return SECRET_PATTERN.test(this.secret.trim()); }

    save(): void {
        this.tried = true;
        if (!this.valid || this.saving) return;
        this.saving = true;
        this.error = '';
        this.api.setSecret(this.id, this.secret.trim()).subscribe({
            next: () => this.ref.close(true),
            error: error => {
                this.saving = false;
                this.error = automationErrorText(error, "The secret couldn't be saved");
            }
        });
    }
}
