import { Component, DestroyRef, ElementRef, ViewChild, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AbstractControl, FormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { Observable, concatMap, map, of, tap } from 'rxjs';
import { notBlankValidator } from '../common/validators/validators';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { SelectButtonModule } from 'primeng/selectbutton';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { CheckboxModule } from 'primeng/checkbox';
import { PasswordModule } from 'primeng/password';
import { McpPlacesComponent } from '../common/components/mcp/mcp-places.component';
import { McpTokenScope } from '../common/service/dto/McpToken';
import { normalizeKeyPrefix } from '../common/service/mcp/mcp-token-scope';
import {
    Automation, AutomationForm, AutomationInterval, CreateAutomationRequest, CreatedAutomation, HEADER_NAME_PATTERN,
    HEADER_VALUE_PATTERN, INTERVAL_OPTIONS, LINK_OPTIONS, SECRET_PATTERN, TestResult
} from './automation';
import { AutomationApiService } from './automation-api.service';
import { automationErrorText, testResultText } from './automation-errors';

export interface AutomationPlace { connectionId: string; bucket: string; prefix: string }

export interface AutomationFormData {
    /** Set when editing; absent for a new automation. */
    automation?: Automation;
    /** Prefilled folder when opened from the Explorer. */
    place?: AutomationPlace;
}

export interface AutomationFormResult { created?: CreatedAutomation; updated?: Automation }


/** https only, no credentials or #fragment (the server checks more). */
function httpsUrl(control: AbstractControl): ValidationErrors | null {
    const value = (control.value ?? '').trim();
    if (!value) return null;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password && !url.hash ? null : { https: true };
    } catch {
        return { https: true };
    }
}

type SecretSource = 'generate' | 'own';

/**
 * New and Edit automation form. On edit, the signing secret is managed from the details page,
 * and the extra header is saved with its own calls (see `save`).
 */
@Component({
    selector: 'app-automation-form',
    imports: [ReactiveFormsModule, ButtonModule, InputTextModule, SelectModule, SelectButtonModule,
        ToggleSwitchModule, CheckboxModule, PasswordModule, McpPlacesComponent],
    templateUrl: './automation-form.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['./automations.scss']
})
export class AutomationFormComponent {

    readonly intervals = INTERVAL_OPTIONS;
    readonly linkOptions = LINK_OPTIONS;
    readonly secretSources = [
        { label: 'Generate a secret', value: 'generate' as SecretSource },
        { label: 'Use my own', value: 'own' as SecretSource },
    ];

    readonly editing: Automation | null;
    readonly initialPlace: McpTokenScope | null;
    readonly fromFolder: boolean;

    @ViewChild(McpPlacesComponent, { static: true }) placesField: McpPlacesComponent;

    submitting = false;
    testing = false;
    error = '';
    testResult: { ok: boolean; text: string } | null = null;

    /** What an edit already saved before a later step failed; added to the error message. */
    private partlySaved = '';
    private readonly destroyRef = inject(DestroyRef);

    form = this.fb.nonNullable.group({
        name: ['', [Validators.required, notBlankValidator, Validators.maxLength(100)]],
        recursive: [true],
        glob: ['', Validators.maxLength(200)],
        interval: ['5m' as AutomationInterval],
        targetUrl: ['', [Validators.required, Validators.maxLength(2048), httpsUrl]],
        linkMinutes: [60],
        signatureEnabled: [true],
        secretSource: ['generate' as SecretSource],
        secret: [''],
        headerEnabled: [false],
        headerName: ['', [Validators.maxLength(64), Validators.pattern(HEADER_NAME_PATTERN)]],
        headerValue: ['', [Validators.maxLength(1024), Validators.pattern(HEADER_VALUE_PATTERN)]],
    });

    constructor(private fb: FormBuilder,
                private host: ElementRef<HTMLElement>,
                private ref: DynamicDialogRef,
                private api: AutomationApiService,
                config: DynamicDialogConfig<AutomationFormData>) {
        const data = config.data ?? {};
        this.editing = data.automation ?? null;
        const a = this.editing;
        const place = a ? { connectionId: a.connectionId, bucket: a.bucket, prefix: a.prefix } : data.place;
        this.fromFolder = !a && !!data.place;
        this.initialPlace = place
            ? { connectionId: place.connectionId, bucket: place.bucket, keyPrefix: place.prefix || null } : null;
        if (a) {
            this.form.patchValue({
                name: a.name, recursive: a.recursive, glob: a.glob ?? '', interval: a.interval,
                targetUrl: a.targetUrl, linkMinutes: a.linkMinutes, signatureEnabled: a.signatureEnabled,
                headerEnabled: !!a.headerName, headerName: a.headerName ?? '',
            });
        }
    }

    get signature(): boolean { return this.form.controls.signatureEnabled.value; }
    get header(): boolean { return this.form.controls.headerEnabled.value; }
    get ownSecret(): boolean { return !this.editing && this.form.controls.secretSource.value === 'own'; }

    /** Neither signature nor header: the server refuses this. */
    get noReceiverAuth(): boolean { return !this.signature && !this.header; }

    /** Changing the folder or file pattern makes the server start watching over. */
    get startsOver(): boolean {
        const a = this.editing;
        const draft = this.placesField?.draftPlace;
        if (!a || !draft) return false;
        const value = this.form.getRawValue();
        return draft.connectionId !== a.connectionId || (draft.bucket ?? '').trim() !== a.bucket
            || normalizeKeyPrefix(draft.keyPrefix) !== (a.prefix ?? '') || value.recursive !== a.recursive
            || (value.glob.trim() || null) !== (a.glob || null);
    }

    get watchedPath(): string {
        const draft = this.placesField?.draftPlace;
        return `${(draft?.bucket ?? '').trim()}/${normalizeKeyPrefix(draft?.keyPrefix)}`;
    }

    get hostChanged(): boolean {
        if (!this.editing) return false;
        try {
            return new URL(this.form.controls.targetUrl.value.trim()).host.toLowerCase() !== this.editing.targetHost;
        } catch {
            return false;
        }
    }

    submit(): void {
        if (this.submitting) return;
        const request = this.buildRequest();
        if (!request) return;
        this.submitting = true;
        this.error = '';
        const done = (result: AutomationFormResult) => this.ref.close(result);
        this.partlySaved = '';
        const fail = (error: unknown) => {
            this.submitting = false;
            this.error = automationErrorText(error, this.editing ? "The automation couldn't be saved"
                : "The automation couldn't be created") + (this.partlySaved ? ` ${this.partlySaved}` : '');
        };
        if (!this.editing) {
            this.api.create(request).pipe(takeUntilDestroyed(this.destroyRef))
                .subscribe({ next: created => done({ created }), error: fail });
            return;
        }
        this.save(this.editing, request).pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({ next: updated => done({ updated }), error: fail });
    }

    /** Test before saving. Approves the host; signed only if the user entered their own secret. */
    sendTest(): void {
        if (this.testing) return;
        const request = this.buildRequest();
        if (!request) return;
        this.testing = true;
        this.testResult = null;
        this.error = '';
        this.api.testDraft(request).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (result: TestResult) => {
                this.testing = false;
                this.testResult = { ok: result.delivered, text: testResultText(result) };
            },
            error: error => {
                this.testing = false;
                this.testResult = { ok: false, text: automationErrorText(error, "The test file couldn't be sent") };
            }
        });
    }

    cancel(): void {
        this.ref.close();
    }

    /**
     * Sets a new header before saving the form, and removes one after. Otherwise a save that also
     * turns the signature off (or on) could briefly leave neither, which the server refuses.
     */
    private save(a: Automation, request: CreateAutomationRequest): Observable<Automation> {
        const form: AutomationForm = { ...request };
        delete (form as CreateAutomationRequest).header;
        delete (form as CreateAutomationRequest).secret;
        const value = this.form.getRawValue();
        // An empty value keeps the stored one (only allowed when the name is unchanged).
        const setHeader = value.headerEnabled && !!value.headerValue;
        const clearHeader = !value.headerEnabled && !!a.headerName;
        const before = setHeader
            ? this.api.setHeader(a.id, { name: value.headerName.trim(), value: value.headerValue })
                .pipe(tap(() => this.partlySaved = 'The new extra header was saved.'))
            : of(null);
        return before.pipe(
            concatMap(() => this.api.update(a.id, form)),
            tap(() => this.partlySaved = 'The other changes were saved.'),
            concatMap(updated => clearHeader
                ? this.api.clearHeader(a.id).pipe(map(() => ({ ...updated, headerName: null })))
                : of(updated)));
    }

    /** Scrolls to the first error: the form is taller than the dialog, so it may be out of view. */
    private showFirstProblem(): void {
        setTimeout(() => {
            const first = this.host.nativeElement.querySelector<HTMLElement>(
                '.p-error, input.ng-invalid.ng-touched, .ng-invalid.ng-touched input');
            first?.scrollIntoView({ block: 'center', behavior: 'smooth' });
            const input = first instanceof HTMLInputElement ? first : null;
            input?.focus({ preventScroll: true });
        });
    }

    /** The request, or null after showing what is wrong. */
    private buildRequest(): CreateAutomationRequest | null {
        const value = this.form.getRawValue();
        const secret = this.form.controls.secret;
        secret.setErrors(this.signature && this.ownSecret && !SECRET_PATTERN.test(value.secret.trim())
            ? { secret: true } : null);
        const headerName = this.form.controls.headerName;
        const headerValue = this.form.controls.headerValue;
        // On edit, an unchanged header name keeps its stored value (the server never returns it).
        const keepsValue = !!this.editing?.headerName && value.headerName.trim() === this.editing.headerName;
        // Clear errors set by an earlier submit first.
        headerName.updateValueAndValidity();
        headerValue.updateValueAndValidity();
        if (this.header) {
            if (!value.headerName.trim()) headerName.setErrors({ required: true });
            if (!value.headerValue && !keepsValue) headerValue.setErrors({ required: true });
        }
        const place = this.placesField.placeForRequest();
        const headerOk = !this.header || (headerName.valid && headerValue.valid);
        if (!place || this.noReceiverAuth || this.form.controls.name.invalid || this.form.controls.targetUrl.invalid
            || this.form.controls.glob.invalid || secret.invalid || !headerOk) {
            this.form.markAllAsTouched();
            this.showFirstProblem();
            return null;
        }
        return {
            name: value.name.trim(),
            connectionId: place.connectionId,
            bucket: place.bucket!,
            prefix: place.keyPrefix ?? '',
            recursive: value.recursive,
            glob: value.glob.trim() || null,
            interval: value.interval,
            targetUrl: value.targetUrl.trim(),
            linkMinutes: value.linkMinutes,
            signatureEnabled: value.signatureEnabled,
            ...(this.signature && this.ownSecret ? { secret: value.secret.trim() } : {}),
            ...(!this.editing && this.header ? { header: { name: value.headerName.trim(), value: value.headerValue } } : {}),
        };
    }
}
