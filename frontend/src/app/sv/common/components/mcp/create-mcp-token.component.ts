import { Component, DestroyRef, ViewChild, inject, ChangeDetectionStrategy } from '@angular/core';
import { DatePipe } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AbstractControl, FormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { DynamicDialogRef } from 'primeng/dynamicdialog';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { DatePickerModule } from 'primeng/datepicker';
import {
    customExpiryDefault, customExpiryError, EXPIRY_PRESET_OPTIONS, ExpiryPreset, expiryFromPreset, maxExpiryDate, minExpiryDate
} from '../../service/mcp/mcp-token-status';
import { McpTokenService } from '../../service/mcp/mcp-token.service';
import { CreateMcpTokenRequest } from '../../service/dto/CreateMcpTokenRequest';
import { FilePermission, McpAutomationPermission } from '../../service/dto/McpToken';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { McpPlacesComponent } from './mcp-places.component';
import { McpAutomationsChoiceComponent } from './mcp-automations-choice.component';
import { McpFilePermissionsComponent } from './mcp-file-permissions.component';
import { McpHistoryChoiceComponent } from './mcp-history-choice.component';
import { historyPermissions } from '../../service/mcp/mcp-file-permissions';
import { HistoryAccess } from '../../../storage-manager/common/history-access';

// Mirrors the server's @NotBlank, which Validators.required does not: '   ' passes it.
function notBlank(control: AbstractControl): ValidationErrors | null {
    return control.value?.trim() ? null : { required: true };
}

@Component({
    selector: 'app-create-mcp-token',
    imports: [ReactiveFormsModule, ButtonModule, InputTextModule, SelectModule, DatePickerModule, DatePipe,
        McpPlacesComponent, McpAutomationsChoiceComponent, McpFilePermissionsComponent, McpHistoryChoiceComponent],
    changeDetection: ChangeDetectionStrategy.Eager,
    templateUrl: './create-mcp-token.component.html'
})
export class CreateMcpTokenComponent {

    readonly expiryPresets = EXPIRY_PRESET_OPTIONS;

    readonly automationsOn: boolean;

    /** Off against a server that would refuse a key holding the history permissions. */
    readonly historyOn: boolean;

    readonly minDate = minExpiryDate();
    readonly maxDate = maxExpiryDate();

    @ViewChild(McpPlacesComponent, { static: true }) placesField: McpPlacesComponent;

    submitting = false;
    submitFailed = false;

    private readonly destroyRef = inject(DestroyRef);

    form = this.formBuilder.nonNullable.group({
        name: ['', [Validators.required, notBlank, Validators.maxLength(100)]],
        // Read only to start: anything more is the user's choice. Never empty on submit.
        filePermissions: [['LIST', 'OPEN'] as FilePermission[], Validators.required],
        expiryPreset: ['90d' as ExpiryPreset, Validators.required],
        customExpiry: [null as Date | null],
        automations: ['NONE' as McpAutomationPermission],
        // No history unless the user picks it: it reaches what a delete left behind.
        history: ['NONE' as HistoryAccess]
    });

    constructor(private formBuilder: FormBuilder,
                private ref: DynamicDialogRef,
                private mcpTokenService: McpTokenService,
                server: ServerFeatures) {
        this.automationsOn = server.shown('automations');
        this.historyOn = server.servesKeyHistory();
        // An empty date field read as a form with nothing to pick: Custom opens on a date
        // already chosen (a month ahead), which the user changes or keeps.
        this.form.controls.expiryPreset.valueChanges
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(preset => {
                if (preset === 'custom' && !this.form.controls.customExpiry.value) {
                    this.form.controls.customExpiry.setValue(customExpiryDefault());
                }
            });
    }

    get isCustom(): boolean { return this.form.value.expiryPreset === 'custom'; }

    submit(): void {
        if (this.submitting) return;
        // customExpiry has no validators, so a stale error survives a switch back to a preset.
        this.form.controls.customExpiry.setErrors(
            this.isCustom ? customExpiryError(this.form.value.customExpiry ?? null) : null
        );
        const scopes = this.placesField.scopesForRequest();
        if (!this.form.valid || !scopes) {
            this.form.markAllAsTouched();
            return;
        }

        const value = this.form.getRawValue();
        const expiresAt = value.expiryPreset === 'custom'
            ? value.customExpiry!.toISOString()
            : expiryFromPreset(value.expiryPreset);

        const request: CreateMcpTokenRequest = {
            name: value.name.trim(),
            filePermissions: this.historyOn
                ? [...value.filePermissions, ...historyPermissions(value.history)]
                : value.filePermissions,
            expiresAt,
            // Omitted rather than empty: a whole-account token is the request an older client sends.
            ...(scopes.length ? { scopes } : {}),
            // Sent only when automations are on.
            ...(this.automationsOn ? { automations: value.automations, purpose: 'AGENT' as const } : {})
        };

        // The dialog mints so its mask holds the page still until the plaintext is in hand.
        this.submitting = true;
        this.submitFailed = false;
        this.mcpTokenService.create(request)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: created => this.ref.close(created),
                error: () => { this.submitting = false; this.submitFailed = true; }
            });
    }

    cancel(): void {
        this.ref.close();
    }
}
