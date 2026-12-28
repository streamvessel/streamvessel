import { Component, DestroyRef, ViewChild, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AbstractControl, FormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { notBlankValidator } from '../../common/validators/validators';
import { DynamicDialogRef } from 'primeng/dynamicdialog';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { SelectButtonModule } from 'primeng/selectbutton';
import { McpPlacesComponent } from '../../common/components/mcp/mcp-places.component';
import { McpTokenService } from '../../common/service/mcp/mcp-token.service';
import { FilePermission, McpAutomationPermission } from '../../common/service/dto/McpToken';
import { APP_TOKEN_AUTOMATION_OPTIONS, mayWatchFolders } from '../../common/service/mcp/mcp-file-permissions';
import { McpFilePermissionsComponent } from '../../common/components/mcp/mcp-file-permissions.component';
import { EXPIRY_PRESET_OPTIONS, ExpiryPreset, expiryFromPreset } from '../../common/service/mcp/mcp-token-status';
import { summarizeError } from '../../../service/app-messages.service';

/** The backend refuses an automation on a key without List files and Open files. */
function watchesFolders(control: AbstractControl<FilePermission[]>): ValidationErrors | null {
    return mayWatchFolders(control.value ?? []) ? null : { watchesFolders: true };
}

/**
 * "New token for an app": an MCP token with purpose AUTOMATION, so it is listed under App access
 * instead of on MCP access. File access and automation permission are chosen separately.
 */
@Component({
    selector: 'app-app-token-dialog',
    imports: [ReactiveFormsModule, ButtonModule, InputTextModule, SelectModule, SelectButtonModule, McpPlacesComponent, McpFilePermissionsComponent],
    changeDetection: ChangeDetectionStrategy.Eager,
    templateUrl: './app-token-dialog.component.html'
})
export class AppTokenDialogComponent {
    readonly automationOptions = APP_TOKEN_AUTOMATION_OPTIONS;
    readonly expiryPresets = EXPIRY_PRESET_OPTIONS.filter(option => option.value !== 'custom');

    @ViewChild(McpPlacesComponent, { static: true }) placesField: McpPlacesComponent;

    submitting = false;
    error = '';
    private readonly destroyRef = inject(DestroyRef);

    form = this.fb.nonNullable.group({
        name: ['', [Validators.required, notBlankValidator, Validators.maxLength(100)]],
        filePermissions: [['LIST', 'OPEN'] as FilePermission[], [Validators.required, watchesFolders]],
        automations: ['MANAGE' as McpAutomationPermission],
        expiryPreset: ['90d' as Exclude<ExpiryPreset, 'custom'>],
    });

    constructor(private fb: FormBuilder, private ref: DynamicDialogRef, private tokens: McpTokenService) {
    }

    submit(): void {
        if (this.submitting) return;
        const scopes = this.placesField.scopesForRequest();
        if (this.form.invalid || !scopes) {
            this.form.markAllAsTouched();
            return;
        }
        const value = this.form.getRawValue();
        this.submitting = true;
        this.error = '';
        this.tokens.create({
            name: value.name.trim(), filePermissions: value.filePermissions, expiresAt: expiryFromPreset(value.expiryPreset),
            automations: value.automations, purpose: 'AUTOMATION',
            ...(scopes.length ? { scopes } : {})
        }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: created => this.ref.close(created),
            error: error => {
                this.submitting = false;
                this.error = summarizeError(error, "The token couldn't be created");
            }
        });
    }

    cancel(): void {
        this.ref.close();
    }
}
