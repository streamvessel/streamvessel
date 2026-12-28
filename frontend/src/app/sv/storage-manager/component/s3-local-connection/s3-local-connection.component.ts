import { Component, inject, ChangeDetectionStrategy } from '@angular/core';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { FormGroup, Validators } from "@angular/forms";
import { FieldError } from "../../../common/service/dto/FieldError";
import { applyFieldErrors } from '../../../common/forms/field-errors';
import { DialogService } from "primeng/dynamicdialog";
import { finalize } from "rxjs";
import { ConnectionTypeEnum } from "../../service/dto/S3Connection";
import {
    bucketPathValidator,
    endpointValidator,
    ipRequiresPathStyleValidator,
    regionValidator,
} from "../../../common/validators/validators";
import { normalizeBucketPath, parseBucketPath, ProviderId, ProviderTemplate, regionMismatchFromError } from '@stream-vessel/s3-endpoint-kit';
import { HostAccessService } from '../../service/host-access.service';
import { TestConnectionResult } from '../../service/dto/TestConnectionResult';
import { ConnectionAttemptRecorder } from '../../service/connection-attempt-recorder';
import { ConnectionIssueReportService } from '../../service/connection-issue-report.service';
import { ConnectionReportComponent } from '../connection-report/connection-report.component';
import { RedactionContext, scrubText } from '../../common/connection-report-redaction';
import { ReportAttempt } from '../../common/connection-report';
import { connectionToOrigins } from '../../common/connection-origins';
import { HostUnreachable, hostUnreachable } from '../../common/host-unreachable';
import { testFailureHint } from '../../common/test-failure-hint';
import { describeTestFailure, TestFailure, wordingFor } from '../../common/connection-failure';
import { errorFacts } from '../../common/storage-error-facts';
import { ROLE_REFUSED } from '../../common/assume-role';
import { clearTestVerdicts } from '../../common/assume-role-form';
import { regionAdvice } from '../../common/load-problem';
import { S3ConnectionForm } from '../s3-connection-fields/s3-connection-form';

/**
 * One consistent moment: the form stays editable while a request is in flight, so reading
 * it when the result arrives scrubs the error against credentials the attempt never used.
 */
interface AttemptSnapshot {
    startedAt: number;
    form: any;
    ctx: RedactionContext;
    /** Form revision when the attempt began — a later response is about a form the user has moved on from. */
    revision: number;
}

@Component({
    selector: 'app-s3-local-connection',
    templateUrl: './s3-local-connection.component.html',
    // Destroyed with the dialog — this is what makes "wipe on close" structural.
    providers: [ConnectionAttemptRecorder],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class S3LocalConnectionComponent extends S3ConnectionForm {

    settingsForm: FormGroup = this.formBuilder.group({
        connectionId: [null],
        provider: ['aws' as ProviderId],
        connectionName: ['', Validators.required],
        type: [ConnectionTypeEnum.local],
        accessKey: ['', Validators.required],
        secretKey: ['', Validators.required],
        serviceEndpoint: ['', [Validators.required, endpointValidator]],
        secureTransfer: [true],
        pathStyle: [false],
        region: ['', regionValidator],
        bucketList: [''],
        bucketPath: ['', bucketPathValidator],
        assumeRole: [false],
        roleArn: [''],
        externalId: [''],
        stsEndpoint: ['', endpointValidator],
    }, {
        validators: [ipRequiresPathStyleValidator]
    });
    readonly bucketOffer = this.bucketOfferFor(ConnectionTypeEnum.local);
    readonly awsEndpointTooltip = 'Override the default AWS endpoint (e.g., FIPS, dualstack, VPC interface). Leave empty to derive from region.';
    needsAccess: boolean = false;
    hostUnreachableState: HostUnreachable | null = null;
    /** Whether the currently-visible report offer has already been counted. */
    private reportOfferReported = false;
    private reportOpen = false;
    private lastGrantState = false;

    constructor(private dialogService: DialogService,
                private hostAccess: HostAccessService,
                private recorder: ConnectionAttemptRecorder,
                private reportService: ConnectionIssueReportService) {
        super();
    }

    protected override filled(): void {
        // A saved scope, role or region of the user's own stays where it can be seen.
        const saved = this.settingsForm.value;
        this.advancedExpanded = !!(saved.bucketPath || saved.roleArn || saved.stsEndpoint)
            || (!!saved.region && saved.region !== this.activeTemplate.defaultRegion);
    }

    protected override testSaved(): void {
        void this.hostAccess.isGranted(this.settingsForm.getRawValue()).then(granted => {
            this.lastGrantState = granted;
            if (granted) {
                this.runTest(true);
            } else {
                this.needsAccess = true;
            }
        });
    }

    protected override providerDefaults(template: ProviderTemplate): Record<string, unknown> {
        return { pathStyle: template.defaultPathStyle, region: template.defaultRegion ?? '' };
    }

    protected override clearTestState(): void {
        super.clearTestState();
        this.hostUnreachableState = null;
        this.needsAccess = false;
    }

    onSubmit() {
        clearTestVerdicts(this.settingsForm);
        const snapshot = this.startAttempt();
        if (!this.settingsForm.valid) {
            this.showInvalid();
            return;
        }
        this.saveInProgress = true;
        if (this.settingsForm.value.connectionId) {
            const connectionPayload = this.buildPayload();
            this.s3ConnectionService.updateConnection(connectionPayload)
                .pipe(finalize(() => this.saveInProgress = false))
                .subscribe({
                        next: () => {
                            this.successMessage();
                            this.closeDialog({ connectionId: connectionPayload.connectionId });
                        },
                        error: err => {
                            this.recordAttempt('update', 'error', snapshot, err);
                            this.errorMessage();
                            applyFieldErrors(this.settingsForm, err.error.fieldErrors as FieldError[]);
                            this.revealAdvancedErrors();
                        }
                    }
                );
            return;
        }
        const { provider } = this.settingsForm.value;
        const connectionPayload = this.buildPayload();
        this.s3ConnectionService.createConnection(connectionPayload, provider ?? 'aws')
            .pipe(finalize(() => this.saveInProgress = false))
            .subscribe({
                    next: ({ connectionId }) => {
                        this.successMessage();
                        this.closeDialog(connectionId ? { connectionId } : undefined);
                    },
                    error: err => {
                        this.recordAttempt('create', 'error', snapshot, err);
                    }
                }
            )
    }

    errorMessage(err: any = "") {
        let errorMessage = "Failed, please correct errors";
        if (err.message) {
            errorMessage += `: ${err.message}`;
        }
        this.messageService.add({ severity: 'error', summary: errorMessage })
    }

    async testConnection() {
        clearTestVerdicts(this.settingsForm);
        const snapshot = this.startAttempt();
        if (!this.settingsForm.valid) {
            this.showInvalid();
            this.errorMessage();
            this.recordAttempt('test', 'invalid-form', snapshot);
            return;
        }
        this.lastGrantState = await this.hostAccess.ensureFor(snapshot.form);
        if (!this.lastGrantState) {
            this.recordAttempt('test', 'permission-denied', snapshot);
            return;
        }
        this.runTest();
    }

    /** `auto` for the test the dialog runs by itself on opening a saved connection. */
    private runTest(auto = false) {
        this.testStarted();
        this.needsAccess = false;
        this.hostUnreachableState = null;
        const snapshot = this.startAttempt();
        this.s3ConnectionService.testConnection(
            this.buildPayload(true),
            null,
            { provider: this.activeTemplate.id, context: this.editing ? 'edit' : 'create', auto }
        ).subscribe({
            next: (result: TestConnectionResult) => {
                this.recordAttempt('test', 'success', snapshot);
                // The answer is about values the form no longer holds.
                if (snapshot.revision !== this.formRevision) { return; }
                this.testPassed(result);
                // Silent: valueChanges would clear the tested state this region came from.
                if (result.region && result.region !== this.settingsForm.value.region) {
                    this.settingsForm.patchValue({ region: result.region }, { emitEvent: false });
                }
                this.bucketOffer.confirm(result.endpointBucketScope ?? null);
            },
            error: err => {
                // Record before describeFailure so the raw SDK error reaches the recorder,
                // not the description.
                this.recordAttempt('test', 'error', snapshot, err);
                if (snapshot.revision !== this.formRevision) { return; }
                this.hostUnreachableState = hostUnreachable(err, snapshot.form);
                const failure = this.describeFailure(err, parseBucketPath(snapshot.form.bucketPath).bucket);
                this.bucketOffer.confirm(err?.endpointBucketScope ?? null);
                // A manual setErrors outlives the failure until that control's value changes, so
                // it would block the retry the unreachable block asks for.
                const banner = this.testFailed(failure, () => !this.hostUnreachableState);
                // No toast: this is the one statement of the failure besides the field.
                this.lastFailure = this.hostUnreachableState ? null : banner;
                this.failureHint = testFailureHint(errorFacts(err), {
                    ...snapshot.form,
                    providerIsDefault: this.providerIsDefault,
                    suggestedProvider: this.advice.accessKey?.suggestedProvider,
                    phase: err?.phase,
                });
            }
        });
    }

    /** The unreachable block's offer: a self-hosted server rarely resolves bucket.host. */
    tryPathStyle(): void {
        this.settingsForm.patchValue({ pathStyle: true });
        void this.testConnection();
    }

    async grantAccess() {
        this.lastGrantState = await this.hostAccess.ensureFor(this.settingsForm.getRawValue());
        if (this.lastGrantState) {
            this.runTest();
        }
    }

    /**
     * Two distinct failures, not one. A first failure is usually a typo the user fixes in
     * seconds, and a report built from it carries no sequence to reason about — the value
     * of the payload is largely in what changed between attempts.
     */
    private static readonly FAILURES_BEFORE_OFFER = 2;

    private readonly server = inject(ServerFeatures);

    get canReport(): boolean {
        return this.server.shown('connectionReports')
            && this.recorder.distinctFailures() >= S3LocalConnectionComponent.FAILURES_BEFORE_OFFER;
    }

    openReport(): void {
        if (this.reportOpen) return;
        this.reportOpen = true;
        const draft = this.reportService.build(this.recorder.attempts());
        this.dialogService
            .open(ConnectionReportComponent, {
                header: 'Report a connection problem',
                width: '38rem',
                // PrimeNG emits undefined from a header-X or ESC close, so those exits would
                // strand already-sent attempts in the recorder. Both are closed off, leaving
                // the component's own buttons — which always report the outcome.
                closable: false,
                closeOnEscape: false,
                // The dialog holds only redacted snapshots, so the note — free text typed
                // there — can only be scrubbed by a closure over the still-raw form.
                data: { draft, scrubNote: (note: string) => this.scrubWithLiveForm(note) },
            })
            .onClose.subscribe((result: { sent: boolean } | undefined) => {
                this.reportOpen = false;
                if (result?.sent) this.clearRecorded();
            });
    }

    private clearRecorded(): void {
        this.recorder.clear();
        this.reportOfferReported = false;
    }

    private scrubWithLiveForm(text: string): string {
        const raw = this.settingsForm.getRawValue();
        return scrubText(text ?? '', { secretKey: raw.secretKey, externalId: raw.externalId, accessKey: raw.accessKey });
    }

    /**
     * Rising edge only, mirroring syncOfferTelemetry: canReport is read from the template on
     * every change-detection pass, so tracking inside the getter would emit continuously.
     */
    private syncReportOfferTelemetry(): void {
        if (!this.canReport) {
            this.reportOfferReported = false;
            return;
        }
        if (this.reportOfferReported) return;
        this.reportOfferReported = true;
        this.analyticsService.trackConnectionReportOffered();
    }

    private startAttempt(): AttemptSnapshot {
        const form = this.settingsForm.getRawValue();
        return { startedAt: Date.now(), form, ctx: this.redactionContext(form), revision: this.formRevision };
    }

    private redactionContext(raw: any): RedactionContext {
        return {
            mode: raw.connectionId ? 'edit' : 'create',
            formValid: this.settingsForm.valid,
            invalidControls: Object.keys(this.settingsForm.controls)
                .filter(name => this.settingsForm.controls[name].invalid)
                .map(name => ({ control: name, errors: Object.keys(this.settingsForm.controls[name].errors ?? {}) })),
            hostOrigins: connectionToOrigins(raw),
            hostGranted: this.lastGrantState,
            endpointBucketDetection: this.bucketOffer.detection,
        };
    }

    private recordAttempt(operation: ReportAttempt['operation'], outcome: ReportAttempt['outcome'], snapshot: AttemptSnapshot, error?: unknown): void {
        try {
            this.recorder.record({
                operation, outcome, error,
                form: snapshot.form,
                ctx: snapshot.ctx,
                durationMs: Date.now() - snapshot.startedAt,
            });
            this.syncReportOfferTelemetry();
        } catch {
            // This runs before handleError. The report must never cost the user the
            // failure it exists to describe.
        }
    }

    private buildPayload(includeRawValue = false): any {
        const base = includeRawValue ? this.settingsForm.getRawValue() : this.settingsForm.value;
        const { provider, ...rest } = base;
        return { ...rest, region: base.region?.trim() ?? '', bucketPath: normalizeBucketPath(base.bucketPath) };
    }

    /** `described` is set when the shared description, not a step-specific one, explains the failure. */
    /** A failed test in words: a step-specific cause where the step names one, else the shared description. */
    private describeFailure(error: Error, bucket: string | null): TestFailure {
        // Ahead of the switch: RunPod refuses a wrong region as a 401 AccessDenied.
        const mismatch = regionMismatchFromError(error);
        if (mismatch) {
            const text = regionAdvice(mismatch.expectedRegion, {
                serviceEndpoint: this.settingsForm.get('serviceEndpoint')?.value,
                region: this.settingsForm.get('region')?.value,
            });
            return { text, fieldError: { field: 'region', errorCode: 'AuthorizationHeaderMalformed' }, keepText: true };
        }
        const stepFailure = this.stepFailure(error);
        if (stepFailure) {
            return stepFailure;
        }
        const listingDenied = (error.name === 'AccessDenied' || error.name === 'AccessDeniedException')
            && !this.settingsForm.get('bucketPath')?.value;
        if (listingDenied) {
            return { text: wordingFor('ListBucketsDenied', bucket), fieldError: { field: 'bucketPath', errorCode: 'ListBucketsDenied' } };
        }
        const described = describeTestFailure(errorFacts(error), this.activeTemplate.id, bucket);
        return { ...described, text: described.text || error.message || 'The test could not be completed. Try again in a moment.' };
    }

    /** The causes only a named step of the test can tell apart, each with its own sentence. */
    private stepFailure(error: Error): TestFailure | null {
        const own = (text: string, fieldError: FieldError | null = null): TestFailure => ({ text, fieldError, keepText: true });
        switch (error.name) {
            case 'AccessDeniedException':
            case 'AccessDenied':
                if (this.assumeRoleOn && error['phase'] === 'assume-role') {
                    if (this.roleArnRule === 'optional') {
                        // MinIO: no role to blame, and the field may be blank by design.
                        return own(ROLE_REFUSED.optional.form);
                    }
                    return own(this.roleArnRule === 'aws'
                        ? "Cannot assume this role. Check the role's trust policy and ensure your IAM user has sts:AssumeRole permission."
                        : ROLE_REFUSED.required.form,
                        { field: "roleArn", errorCode: "AssumeRoleDenied" });
                }
                if (error['phase'] === 'head-bucket') {
                    return own("Access denied to the bucket. Check that your IAM allows s3:ListBucket on it.",
                        { field: 'bucketPath', errorCode: 'BucketForbidden' });
                }
                if (error['phase'] === 'list-objects') {
                    return own("Bucket reachable but listing the prefix was denied. Check that your IAM allows s3:ListBucket scoped to the prefix.",
                        { field: 'bucketPath', errorCode: 'PrefixForbidden' });
                }
                if (this.settingsForm.get('assumeRole').value) {
                    return own("Role assumed successfully, but it lacks S3 permissions. Check the role's S3 policy.");
                }
                return null;
            case 'MalformedPolicyDocumentException':
                // Not InvalidRoleArn: its AWS-shaped example is wrong on Ceph, and the ARN may be fine.
                return own("STS rejected this role ARN or its policy.", { field: "roleArn", errorCode: "RoleArnRejected" });
            case 'RegionDisabledException':
                return own("STS is not enabled in this region.");
            default:
                return null;
        }
    }
}
