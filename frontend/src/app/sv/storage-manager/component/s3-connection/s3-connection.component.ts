import { Component, ChangeDetectionStrategy } from '@angular/core';
import { FormGroup, Validators } from "@angular/forms";
import { FieldError } from "../../../common/service/dto/FieldError";
import { applyFieldErrors } from '../../../common/forms/field-errors';
import { CheckboxChangeEvent } from "primeng/checkbox";
import { S3Bucket } from "../../service/dto/s3Bucket";
import { catchError, concatMap, EMPTY, finalize, Observable, of, tap } from "rxjs";
import { ConnectionTypeEnum } from "../../service/dto/S3Connection";
import { FeaturesService } from "../../../../service/features.service";
import { bucketPathValidator, endpointValidator, externalIdValidator, regionValidator } from '../../../common/validators/validators';
import { TestConnectionResult } from '../../service/dto/TestConnectionResult';
import { EndpointBucketDetection, getProviderTemplate, normalizeBucketPath, parseBucketPath, ProviderId } from '@stream-vessel/s3-endpoint-kit';
import { endpointValidatorsFor } from '../../common/connection-provider';
import { describeTestFailure, TestFailure, wordedForField } from '../../common/connection-failure';
import { ErrorFacts, errorFacts } from '../../common/storage-error-facts';
import { testFailureHint } from '../../common/test-failure-hint';
import { expectedRegionOf, regionAdvice } from '../../common/load-problem';
import { corsStatusDisplay, CorsStatusDisplay, summarizeCorsOutcomes, CORS_ERROR_TOAST_LIFE_MS } from './cors-status-display';
import { CorsOutcome } from '../../service/dto/CorsOutcome';
import { ASSUME_ROLE_FIELDS, AssumeRoleField, clearTestVerdicts } from '../../common/assume-role-form';
import { S3ConnectionForm } from '../s3-connection-fields/s3-connection-form';

@Component({
    selector: 'app-s3-credentials',
    templateUrl: './s3-connection.component.html',
    styleUrls: ['./s3-connection.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class S3ConnectionComponent extends S3ConnectionForm {

    // No path-style here, unlike the device form: the server picks it for any custom endpoint.
    settingsForm: FormGroup = this.formBuilder.group({
        connectionId: [null],
        // Form-only: picks the template, and is stripped before anything is sent.
        provider: ['aws' as ProviderId],
        connectionName: ['', Validators.required],
        accessKey: ['', Validators.required],
        secretKey: ['', Validators.required],
        serviceEndpoint: ['', endpointValidatorsFor(getProviderTemplate('aws'))],
        type: [ConnectionTypeEnum.cloud, Validators.required],
        newSecretKey: [false],
        corsAllowed: [true],
        bucketList: [''],
        bucketPath: ['', bucketPathValidator],
        region: ['', regionValidator],
        assumeRole: [false],
        roleArn: [''],
        // Stricter than the device form: the server refuses a malformed ID at save.
        externalId: ['', externalIdValidator],
        stsEndpoint: ['', endpointValidator],
    });
    readonly bucketOffer = this.bucketOfferFor(ConnectionTypeEnum.cloud);
    readonly awsEndpointTooltip = 'Override the default AWS endpoint (e.g., FIPS, dualstack, VPC interface). Leave empty to use the global one.';
    // Hide the Bucket / path field on the cloud form until the backend ships
    // scoped-connection support. Flag is off by
    // default in every env; flip to true in environment.ts / .prod.ts once the
    // backend's TestConnectionResult envelope and OUT_OF_SCOPE enforcement land.
    get scopedCloudEnabled(): boolean { return this.features.isEnabled('SCOPED_CLOUD_CONNECTIONS_ENABLED'); }
    override get bucketPathShown(): boolean { return this.scopedCloudEnabled; }
    corsInProgress: boolean = false;
    get applyCorsLabel(): string { return this.settingsForm.dirty ? 'Save & apply CORS' : 'Apply CORS'; }
    readonly corsDisplay = corsStatusDisplay;
    /** The scoped bucket's CORS, beside "Scope verified"; null when the backend does not report it. */
    get scopedCors(): CorsStatusDisplay | null {
        const result = this.testResult;
        if (!result || result.mode !== 'scoped' || !result.corsStatus) {
            return null;
        }
        return corsStatusDisplay({ name: result.bucket, corsStatus: result.corsStatus, corsError: result.corsError });
    }
    private initialMaskedSecretKeyValue: string;
    // Set by every path that persists a change, not only onSubmit's — Apply CORS calls
    // saveEdits() without closing the dialog, so a save can be real while the trigger's own
    // rule ("check when a connection is saved") would otherwise be silently false for whatever
    // closes the dialog afterward, Cancel included. closeDialog falls back to this when it is
    // not handed a result of its own.
    private savedConnectionId: string | null = null;
    /** The role fields as opened. Each is sent only once changed: the server keeps one left out, clears one sent empty. */
    private initialRole: Record<AssumeRoleField, unknown>;

    constructor(private features: FeaturesService) {
        super();
    }

    protected override filled(): void {
        this.initialRole = this.roleValues(this.settingsForm.getRawValue());
        // A saved region, scope, role or AWS endpoint override stays where it can be seen.
        const saved = this.settingsForm.value;
        this.advancedExpanded = !!saved.region || !!saved.bucketPath
            || (this.activeTemplate.id === 'aws' && !!saved.serviceEndpoint)
            || (this.activeTemplate.supportsAssumeRole && Object.values(this.initialRole).some(Boolean));
    }

    protected override testSaved(): void {
        this.initialMaskedSecretKeyValue = this.settingsForm.value['secretKey'];
        this.disableSecretKey();
        this.testConnection(true);
    }

    /** Whether the role's fields are on screen. */
    protected override get roleFieldsChecked(): boolean {
        return this.activeTemplate.supportsAssumeRole && this.assumeRoleOn;
    }

    onSubmit(){
        clearTestVerdicts(this.settingsForm);
        if (this.settingsForm.invalid) {
            this.showInvalid();
            return;
        }
        this.saveInProgress = true;
        if (this.settingsForm.value.connectionId) {
            const payload = this.buildPayload();
            this.s3ConnectionService.updateConnection(payload)
                .pipe(finalize(() => this.saveInProgress = false))
                .subscribe({
                    next: (outcomes) => {
                        this.successMessage();
                        this.showCorsOutcomes(outcomes, true);
                        this.savedConnectionId = payload.connectionId;
                        this.closeDialog({ connectionId: payload.connectionId });
                    },
                    error: err => {
                    const unplaced = this.applyFieldErrors(err);
                    this.errorMessage(this.signInAgain(err) || unplaced || '');
                },
                }
            );
            return;
        }
        const payload = this.buildPayload();
        this.s3ConnectionService.createConnection(payload, this.activeTemplate.id)
            .pipe(finalize(() => this.saveInProgress = false))
            .subscribe({
                next: ({ corsOutcomes, connectionId }) => {
                    this.successMessage();
                    this.showCorsOutcomes(corsOutcomes, true);
                    if (connectionId) {
                        this.savedConnectionId = connectionId;
                    }
                    this.closeDialog(connectionId ? { connectionId } : undefined);
                },
                error: err => {
                    const unplaced = this.applyFieldErrors(err);
                    this.errorMessage(this.signInAgain(err) || unplaced || '');
                },
            }
        )
    }

    errorMessage(detail: string = '') {
        this.messageService.add({ severity: 'error', summary: 'Failed, please correct errors' + (detail ? `: ${detail}` : '') });
    }

    corsErrorMessage(err: any, unplaced: string | null = null) {
        const detail = unplaced ?? err?.error?.message;
        this.messageService.add({
            severity: 'error',
            summary: 'Error when setting CORS for one or more of buckets.' + (detail ? ` (${detail})` : ''),
            life: CORS_ERROR_TOAST_LIFE_MS
        })
    }

    private showCorsOutcomes(outcomes: CorsOutcome[] | null, failuresOnly = false) {
        summarizeCorsOutcomes(outcomes)
            .filter(toast => !failuresOnly || toast.severity === 'error')
            .forEach(toast => this.messageService.add(toast));
    }

    /** Marks the server's field errors; returns a fieldless refusal's words (MinIO) for the caller's toast. */
    private applyFieldErrors(err: any): string | null {
        let unplaced: string | null = null;
        const placed = ((err?.error?.fieldErrors as FieldError[] | undefined) ?? [])
            .filter(error => this.showsErrorOn(error.field))
            .map(error => {
                const worded = wordedForField(error, this.roleArnRule);
                if (!worded) {
                    const facts = { ...errorFacts(err), code: error.errorCode, field: error.field };
                    unplaced = describeTestFailure(facts, this.activeTemplate.id, null, this.roleArnRule).text;
                }
                return worded;
            })
            .filter(Boolean);
        applyFieldErrors(this.settingsForm, placed);
        this.revealAdvancedErrors();
        return unplaced;
    }

    /** With no region chosen, Region holds nothing to fix, and an error on it would block the retry. */
    private showsErrorOn(field: string): boolean {
        if (field === 'region') {
            return !!this.settingsForm.value.region?.trim();
        }
        if ((ASSUME_ROLE_FIELDS as readonly string[]).includes(field)) {
            return this.roleFieldsChecked;
        }
        return field !== 'bucketPath' || this.scopedCloudEnabled;
    }

    private signInAgain(err: any): string {
        return err?.status === 401 ? 'Sign in again to use account connections' : '';
    }

    /** What a failed test said, in words, and the field it points at. */
    private describeFailure(err: any, facts: ErrorFacts): TestFailure {
        if (err?.status === 401) {
            return { text: this.signInAgain(err), fieldError: null };
        }
        const expected = expectedRegionOf(err);
        if (expected) {
            const text = regionAdvice(expected, {
                serviceEndpoint: this.settingsForm.value.serviceEndpoint,
                region: this.settingsForm.value.region,
            });
            const fieldError = facts.field && facts.code ? { field: facts.field, errorCode: facts.code } : null;
            return { text, fieldError, keepText: true };
        }
        const bucket = parseBucketPath(this.settingsForm.value.bucketPath).bucket;
        const described = describeTestFailure(facts, this.activeTemplate.id, bucket, this.roleArnRule);
        return {
            ...described,
            text: described.text ?? err?.error?.message ?? 'The test could not be completed. Try again in a moment.',
        };
    }

    // The trigger's rule is "a save happened", not "the Save button is what closed the
    // dialog": whatever the caller hands in wins (onSubmit's two success handlers, which know
    // exactly what they just saved), and otherwise this falls back to the last save recorded
    // during this dialog's lifetime — set even by a save that did not itself close the dialog
    // (Apply CORS's saveEdits()). A dialog that never saved anything still closes with none.
    override closeDialog(result?: { connectionId: string }) {
        const closing = result ?? (this.savedConnectionId ? { connectionId: this.savedConnectionId } : undefined);
        super.closeDialog(closing);
    }

    onNewSecretKeyChange(event: CheckboxChangeEvent) {
        if (event.checked)
            this.enableSecretKey();
        else
            this.disableSecretKey();
    }

    /** `auto` for the test the dialog runs by itself on opening a saved connection. */
    testConnection(auto = false) {
        clearTestVerdicts(this.settingsForm);
        if (this.settingsForm.invalid) {
            this.showInvalid();
            this.errorMessage();
            return;
        }
        this.testStarted();
        const payload = this.buildPayload(true);
        const revision = this.formRevision;
        this.s3ConnectionService.testConnection(
            payload,
            this.settingsForm.value['newSecretKey'],
            { provider: this.activeTemplate.id, context: this.editing ? 'edit' : 'create', auto }
        ).subscribe({
            next: (result: TestConnectionResult | S3Bucket[]) => {
                if (revision !== this.formRevision) { return; }
                // Pre-envelope backends still return a raw S3Bucket[]; treat that as unscoped.
                if (Array.isArray(result)) {
                    this.testPassed({ mode: 'unscoped', buckets: result });
                } else {
                    this.testPassed(result);
                    this.confirmBucketOffer(result.endpointBucketScope);
                }
            },
            error: err => {
                if (revision !== this.formRevision) { return; }
                const facts = errorFacts(err);
                const failure = this.describeFailure(err, facts);
                this.confirmBucketOffer(err?.error?.endpointBucketScope);
                this.lastFailure = this.testFailed(failure, field => this.showsErrorOn(field));
                const form = this.settingsForm.getRawValue();
                const hint = testFailureHint(facts, {
                    provider: form.provider,
                    bucketPath: form.bucketPath,
                    providerIsDefault: this.providerIsDefault,
                    suggestedProvider: this.advice.accessKey?.suggestedProvider,
                });
                this.failureHint = hint === 'bucket-path' && !this.scopedCloudEnabled ? null : hint;
            }
        })
    }

    applyCORSRules() {
        if (this.corsInProgress || this.saveInProgress) {
            return;
        }
        const dirty = this.settingsForm.dirty;
        clearTestVerdicts(this.settingsForm);
        if (dirty && this.settingsForm.invalid) {
            this.showInvalid();
            this.errorMessage();
            return;
        }
        this.corsInProgress = true;
        const save$ = dirty ? this.saveEdits() : of(null);
        save$.pipe(
            concatMap(() => this.s3ConnectionService.setCorsForAllBuckets(this.settingsForm.value['connectionId'])),
            finalize(() => this.corsInProgress = false),
        ).subscribe({
            next: outcomes => {
                this.showCorsOutcomes(outcomes);
                this.testConnection();
            },
            error: err => {
                // A dirty form is tested again at once, and the test marks the fields itself.
                this.corsErrorMessage(err, dirty ? null : this.applyFieldErrors(err));
                if (dirty) {
                    this.testConnection();
                }
            },
        });
    }

    /** The server does not send this yet; when it does, the banner needs nothing more. */
    private confirmBucketOffer(detection: EndpointBucketDetection | null | undefined): void {
        if (this.scopedCloudEnabled) {
            this.bucketOffer.confirm(detection ?? null);
        }
    }

    private saveEdits(): Observable<unknown> {
        const payload = this.buildPayload();
        return this.s3ConnectionService.updateConnection(payload).pipe(
            catchError(err => {
                const unplaced = this.applyFieldErrors(err);
                this.errorMessage(this.signInAgain(err) || unplaced || (err?.error?.message ?? ''));
                return EMPTY;
            }),
            tap(() => {
                this.successMessage();
                this.savedConnectionId = payload.connectionId;
                // Anything typed in flight is not in `payload`; compared before the baseline moves.
                const unchanged = JSON.stringify(this.buildPayload()) === JSON.stringify(payload);
                // What the server now stores.
                this.initialRole = { ...this.initialRole,
                    ...Object.fromEntries(ASSUME_ROLE_FIELDS.filter(field => field in payload).map(field => [field, payload[field]])) };
                if (unchanged) {
                    this.settingsForm.markAsPristine();
                }
            }),
        );
    }

    /** `forTest`: the raw value, with every role field while the role is on. A save sends only changed role fields. */
    private buildPayload(forTest = false): any {
        const base = forTest ? this.settingsForm.getRawValue() : this.settingsForm.value;
        const { provider, assumeRole, roleArn, externalId, stsEndpoint, ...rest } = base;
        return {
            ...rest,
            ...this.rolePayload(base, forTest && this.roleFieldsChecked),
            bucketPath: normalizeBucketPath(base.bucketPath),
            // Blank, not null: the server reads null as "keep the stored region".
            region: base.region?.trim() ?? '',
        };
    }

    private rolePayload(form: any, all: boolean): Partial<Record<AssumeRoleField, unknown>> {
        const now = this.roleValues(form);
        return Object.fromEntries(ASSUME_ROLE_FIELDS
            .filter(field => all || now[field] !== this.initialRole[field])
            .map(field => [field, now[field]]));
    }

    /** Trimmed, as the server keeps them. */
    private roleValues(raw: any): Record<AssumeRoleField, unknown> {
        return {
            assumeRole: !!raw.assumeRole,
            roleArn: raw.roleArn?.trim() ?? '',
            externalId: raw.externalId?.trim() ?? '',
            stsEndpoint: raw.stsEndpoint?.trim() ?? '',
        };
    }

    private disableSecretKey() {
        const secretKeyFormControl = this.settingsForm.get('secretKey');
        secretKeyFormControl.patchValue(this.initialMaskedSecretKeyValue);
        secretKeyFormControl.removeValidators(Validators.required);
        secretKeyFormControl.disable();
    }

    private enableSecretKey() {
        const secretKeyFormControl = this.settingsForm.get('secretKey');
        secretKeyFormControl.enable();
        secretKeyFormControl.patchValue('');
        secretKeyFormControl.addValidators(Validators.required);
    }
}
