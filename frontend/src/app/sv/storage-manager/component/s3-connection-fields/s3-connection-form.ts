import { Directive, ElementRef, inject, OnInit } from '@angular/core';
import { FormBuilder, FormGroup } from '@angular/forms';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { MessageService } from 'primeng/api';
import { distinctUntilChanged, map, startWith } from 'rxjs';
import {
    EndpointBucketDetection,
    getProviderTemplate,
    isAwsEndpoint,
    PROVIDER_TEMPLATES,
    ProviderId,
    ProviderTemplate,
} from '@stream-vessel/s3-endpoint-kit';
import { AnalyticsService } from '../../../../service/analytics.service';
import { anyInvalid, revalidateKeys } from '../../../common/forms/field-errors';
import { RoleArnRule, roleArnRule } from '../../common/assume-role';
import { applyAssumeRoleSwitch, ASSUME_ROLE_FIELDS, assumeRoleOn, syncRoleArnValidators } from '../../common/assume-role-form';
import { BUCKET_PATH_RULES } from '../../common/bucket-path-rules';
import { reportTestFailure, TestFailure } from '../../common/connection-failure';
import { endpointValidatorsFor, providerOfConnection } from '../../common/connection-provider';
import { FieldAdvice, fieldAdvice, NO_ADVICE } from '../../common/credential-advice';
import { EndpointBucketOffer } from '../../common/endpoint-bucket/endpoint-bucket-offer';
import { focusWhenRendered } from '../../common/focus-when-rendered';
import { TestFailureHint } from '../../common/test-failure-hint';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { ConnectionType } from '../../service/dto/S3Connection';
import { S3Bucket } from '../../service/dto/s3Bucket';
import { TestConnectionResult } from '../../service/dto/TestConnectionResult';

/**
 * What the account and the device S3 connection forms have in common: the provider, the endpoint,
 * the role, the advanced options and what a test left on screen. Each form keeps its own controls
 * and validators, how it saves and tests, and how it words a failure. `app-s3-connection-fields`
 * draws the fields both show.
 */
@Directive()
export abstract class S3ConnectionForm implements OnInit {

    abstract settingsForm: FormGroup;
    abstract readonly bucketOffer: EndpointBucketOffer;
    abstract readonly awsEndpointTooltip: string;

    testInProgress: boolean = false;
    testedNegative: boolean = false;
    testResult: TestConnectionResult | null = null;
    /** Last test failure, held until the next test starts. */
    lastFailure: string | null = null;
    /** A likelier cause than the error's name, held like `lastFailure`. */
    failureHint: TestFailureHint | null = null;
    advice: FieldAdvice = NO_ADVICE;
    saveInProgress: boolean = false;
    advancedExpanded: boolean = false;
    readonly providers = PROVIDER_TEMPLATES;
    readonly bucketPathRules = BUCKET_PATH_RULES;
    activeTemplate: ProviderTemplate = getProviderTemplate('aws');

    protected editing = false;
    /** AWS only because the dialog opened on it: neither picked by the user nor a saved connection's. */
    protected providerIsDefault = true;
    /** Counts the form's changes: a test's answer is only about the values it was started with. */
    protected formRevision = 0;

    protected readonly s3ConnectionService = inject(DynamicS3ConnectionService);
    protected readonly formBuilder = inject(FormBuilder);
    protected readonly messageService = inject(MessageService);
    protected readonly analyticsService = inject(AnalyticsService);
    private readonly dynamicDialogConfig = inject(DynamicDialogConfig);
    private readonly host: ElementRef<HTMLElement> = inject(ElementRef);

    /**
     * The bucket-in-endpoint offer: the typing-time hint and a test's confirmation of it. Made only
     * with the Bucket / path field: accepting it writes the bucket there, and a value the form does
     * not show would make a scoped connection the user never asked for.
     */
    protected bucketOfferFor(type: ConnectionType): EndpointBucketOffer {
        return new EndpointBucketOffer(this.analyticsService, type,
            () => this.bucketPathShown && this.activeTemplate.requiresEndpoint);
    }

    get testedPositive(): boolean {
        return !!this.testResult;
    }

    get buckets(): S3Bucket[] {
        return this.testResult?.mode === 'unscoped' ? this.testResult.buckets : [];
    }

    get endpointTooltip(): string {
        const example = this.activeTemplate.endpointExample;
        return example
            ? `Enter the service address, e.g. ${example}. A scheme and port are accepted (https://host:443).`
            : 'Enter the service address (domain name or IP). Examples: example.com, https://example.com:443.';
    }

    get bucketPathShown(): boolean {
        return true;
    }

    /** Read from the control, which holds a new endpoint before the form's own value does. */
    get roleArnRule(): RoleArnRule {
        return roleArnRule(this.activeTemplate, isAwsEndpoint(this.settingsForm.get('serviceEndpoint').value));
    }

    get assumeRoleOn(): boolean {
        return assumeRoleOn(this.settingsForm);
    }

    ngOnInit() {
        this.dynamicDialogConfig.data.dialogRef.close = this.closeDialog.bind(this);
        const conn = this.dynamicDialogConfig.data['connection'];
        // A provider tile on the welcome page.
        const preset: ProviderId | undefined = this.dynamicDialogConfig.data['provider'];
        this.editing = !!conn;
        if (conn) {
            this.providerIsDefault = false;
            this.settingsForm.patchValue({ ...conn, provider: providerOfConnection(conn) });
        } else if (preset) {
            this.selectProvider(preset);
        }
        // Before the test of a saved connection reads form.valid: a saved AWS connection with no
        // endpoint would otherwise trip the initial validators and open on a failure.
        this.applyTemplate(getProviderTemplate(this.settingsForm.value.provider ?? 'aws'));
        this.filled();
        // Moving on or off AWS changes whether a role ARN is required; other keystrokes do not.
        const endpoint = this.settingsForm.get('serviceEndpoint');
        endpoint.valueChanges
            .pipe(startWith(endpoint.value), map(isAwsEndpoint), distinctUntilChanged())
            .subscribe(() => {
                if (this.roleFieldsChecked) {
                    syncRoleArnValidators(this.settingsForm, this.roleArnRule);
                }
            });
        if (!this.editing) {
            this.analyticsService.trackProviderSelected(this.activeTemplate.id, preset ? 'welcome' : 'default');
        }
        if (this.settingsForm.value['connectionId']) {
            this.testSaved();
        }
        this.settingsForm.valueChanges.subscribe(values => {
            this.formRevision++;
            this.clearTestState();
            this.advice = fieldAdvice(this.settingsForm, false);
            this.bucketOffer.update(values);
        });
        this.bucketOffer.update(this.settingsForm.value);
    }

    /** The form holds what it opened with. Opens the advanced options where a saved value there has to be seen. */
    protected abstract filled(): void;

    /** The test the form runs by itself on opening a saved connection. */
    protected abstract testSaved(): void;

    /** What a provider sets besides the endpoints, which every provider clears. */
    protected providerDefaults(_template: ProviderTemplate): Record<string, unknown> {
        return {};
    }

    /** Whether the Role ARN's validators apply. */
    protected get roleFieldsChecked(): boolean {
        return this.assumeRoleOn;
    }

    /** What a test left on screen, gone once a value it was about changes. */
    protected clearTestState(): void {
        this.testedNegative = false;
        this.testInProgress = false;
        this.testResult = null;
        this.failureHint = null;
    }

    onProviderChange(provider: ProviderId): void {
        if (this.settingsForm.value.provider === provider) {
            return;
        }
        this.analyticsService.trackProviderSelected(provider, 'user');
        this.selectProvider(provider);
    }

    /** A provider chosen rather than defaulted to. */
    private selectProvider(provider: ProviderId): void {
        this.providerIsDefault = false;
        const template = getProviderTemplate(provider);
        this.applyTemplate(template);
        this.settingsForm.patchValue({
            provider,
            serviceEndpoint: '',
            // Another server's STS host; these keys must not be sent there.
            stsEndpoint: '',
            ...this.providerDefaults(template),
        });
        revalidateKeys(this.settingsForm);
        if (this.assumeRoleOn) {
            if (!template.supportsAssumeRole) {
                this.settingsForm.get('assumeRole').setValue(false);
            }
            this.onAssumeRoleToggle();
        }
    }

    private applyTemplate(template: ProviderTemplate): void {
        this.activeTemplate = template;
        const endpoint = this.settingsForm.get('serviceEndpoint');
        endpoint.setValidators(endpointValidatorsFor(template));
        endpoint.updateValueAndValidity({ emitEvent: false });
    }

    onAssumeRoleToggle(): void {
        applyAssumeRoleSwitch(this.settingsForm, this.roleArnRule);
    }

    toggleAdvanced(): void {
        this.advancedExpanded = !this.advancedExpanded;
    }

    /** The bucket-path hint's button: the field lives under advanced options, which may be shut. */
    focusBucketPath(): void {
        this.advancedExpanded = true;
        focusWhenRendered(this.host.nativeElement, '#bucketPath');
    }

    applyEndpointBucketSplit(detection: EndpointBucketDetection, source: 'hint' | 'banner'): void {
        this.settingsForm.patchValue({
            serviceEndpoint: detection.correctedEndpoint,
            bucketPath: detection.extractedBucket,
        });
        this.advancedExpanded = true;
        this.bucketOffer.applied(source);
    }

    dismissEndpointBucketHint(): void {
        this.bucketOffer.dismiss(this.settingsForm.value);
    }

    /** An error left on a field nobody can see blocks every retry with nothing to edit that would clear it. */
    protected revealAdvancedErrors(): void {
        const hidden = ['region',
            ...(this.bucketPathShown ? ['bucketPath'] : []),
            ...(this.roleFieldsChecked ? ASSUME_ROLE_FIELDS : []),
            ...(this.activeTemplate.id === 'aws' ? ['serviceEndpoint'] : [])];
        if (anyInvalid(this.settingsForm, hidden)) {
            this.advancedExpanded = true;
        }
    }

    /** Shows what is wrong with the form. */
    protected showInvalid(): void {
        this.settingsForm.markAllAsTouched();
        this.revealAdvancedErrors();
    }

    protected testStarted(): void {
        this.testInProgress = true;
        this.lastFailure = null;
        this.failureHint = null;
    }

    protected testPassed(result: TestConnectionResult): void {
        this.testInProgress = false;
        this.testedNegative = false;
        this.testResult = result;
    }

    /** Marks the field a failure points at, where `showsErrorOn` it, and returns the words for the banner. */
    protected testFailed(failure: TestFailure, showsErrorOn: (field: string) => boolean): string | null {
        this.testResult = null;
        this.testInProgress = false;
        this.testedNegative = true;
        const report = reportTestFailure(this.settingsForm, failure, showsErrorOn);
        this.revealAdvancedErrors();
        this.advice = fieldAdvice(this.settingsForm, true);
        return report.banner;
    }

    successMessage() {
        this.messageService.add({ severity: 'success', summary: 'Saved!', life: 3000 });
    }

    closeDialog(result?: { connectionId: string }) {
        DynamicDialogRef.prototype.close.apply(this.dynamicDialogConfig.data.dialogRef, result ? [result] : []);
    }

    cancel() {
        this.closeDialog();
    }
}
