import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { fakeAsync, tick } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { S3ConnectionFieldsComponent } from '../s3-connection-fields/s3-connection-fields.component';
import { S3ConnectionComponent } from './s3-connection.component';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { MessageService } from 'primeng/api';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { FeaturesService } from '../../../../service/features.service';
import { environment } from '../../../../../environments/environment';
import { CorsOutcome } from '../../service/dto/CorsOutcome';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { CheckboxModule } from 'primeng/checkbox';
import { ValidationErrorComponent } from '../../../common/components/validation-error/validation-error.component';
import { HttpErrorResponse } from '@angular/common/http';
import { AnalyticsService } from '../../../../service/analytics.service';
import { PasswordModule } from 'primeng/password';
import { expectCalledBefore } from '../../../../../testing/call-order';
import { spyObj } from '../../../../../testing/spy-obj';

const analyticsStub = () => spyObj<AnalyticsService>('AnalyticsService', [
    'trackProviderSelected', 'trackBucketSplitSuggested', 'trackBucketSplitApplied', 'trackBucketSplitDismissed'
]);

describe('S3ConnectionComponent', () => {
    let component: S3ConnectionComponent;
    let s3ConnectionService: MockedObject<DynamicS3ConnectionService>;

    const mockDialogConfig = {
        data: {
            dialogRef: { close: () => { } },
            connection: null
        }
    };

    beforeEach(() => {
        s3ConnectionService = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['updateConnection', 'createConnection', 'testConnection', 'setCorsForAllBuckets']);

        TestBed.configureTestingModule({
            imports: [ReactiveFormsModule, PasswordModule],
            declarations: [S3ConnectionComponent, S3ConnectionFieldsComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: DynamicS3ConnectionService, useValue: s3ConnectionService },
                { provide: MessageService, useValue: { add: () => { } } },
                { provide: AnalyticsService, useValue: analyticsStub() },
                { provide: DynamicDialogConfig, useValue: mockDialogConfig },
                { provide: DynamicDialogRef, useValue: { close: () => { } } }
            ]
        });

        component = TestBed.createComponent(S3ConnectionComponent).componentInstance;
        vi.spyOn(component, 'closeDialog').mockImplementation(() => undefined);
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });
});

describe('S3ConnectionComponent on a packaged target', () => {
    let wasTarget: string;

    // Built per test, after the target is set: a kind control would read it at construction.
    const build = () => {
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            imports: [ReactiveFormsModule, CheckboxModule, PasswordModule],
            declarations: [S3ConnectionComponent, S3ConnectionFieldsComponent, ValidationErrorComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: DynamicS3ConnectionService, useValue: spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['updateConnection', 'createConnection', 'testConnection']) },
                { provide: MessageService, useValue: { add: () => { } } },
                { provide: AnalyticsService, useValue: analyticsStub() },
                { provide: DynamicDialogConfig, useValue: { data: { dialogRef: { close: () => { } }, connection: null } } },
                { provide: DynamicDialogRef, useValue: { close: () => { } } },
                { provide: FeaturesService, useValue: { isEnabled: () => false } },
            ],
        });
        return TestBed.createComponent(S3ConnectionComponent);
    };

    beforeEach(() => {
        wasTarget = environment.target;
        (environment as any).target = 'extension';
    });

    afterEach(() => (environment as any).target = wasTarget);

    it('asks for no kind, because it only serves one', () => {
        const fixture = build();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('p-select[formControlName="type"]')).toBeNull();
        expect(fixture.componentInstance.settingsForm.controls['type'].value).toBe(ConnectionTypeEnum.cloud);
        expect(fixture.componentInstance.settingsForm.controls['type'].valid).toBe(true);
    });
});

describe('S3ConnectionComponent (scoped)', () => {
    let component: S3ConnectionComponent;
    let fixture: ComponentFixture<S3ConnectionComponent>;
    let connSvc: MockedObject<DynamicS3ConnectionService>;

    beforeEach(() => {
        connSvc = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['testConnection', 'createConnection', 'updateConnection', 'setCorsForAllBuckets']);

        TestBed.configureTestingModule({
            imports: [ReactiveFormsModule, CheckboxModule, PasswordModule],
            declarations: [S3ConnectionComponent, S3ConnectionFieldsComponent],
            providers: [
                { provide: DynamicS3ConnectionService, useValue: connSvc },
                { provide: MessageService, useValue: { add: () => { } } },
                { provide: AnalyticsService, useValue: analyticsStub() },
                { provide: DynamicDialogConfig, useValue: { data: { dialogRef: {} } } },
                { provide: DynamicDialogRef, useValue: { close: () => { } } },
            ],
            schemas: [NO_ERRORS_SCHEMA],
        });
        fixture = TestBed.createComponent(S3ConnectionComponent);
        component = fixture.componentInstance;
        vi.spyOn(component, 'closeDialog').mockImplementation(() => undefined);
        component.ngOnInit();
    });

    // A browser reaches a scoped bucket like any other, so its CORS stays the owner's to set.
    it('keeps the CORS option and Apply CORS on a scoped connection', fakeAsync(() => {
        component.settingsForm.patchValue({ connectionId: 'c1', bucketPath: 'mybucket/team/' });
        tick();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('#corsAllowed')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="connection-apply-cors-button"]')).not.toBeNull();
    }));

    it("shows the scoped bucket's CORS status beside the scope", () => {
        component.testResult = { mode: 'scoped', bucket: 'mybucket', prefix: 'team/',
            corsStatus: 'FAILED', corsError: 'AccessDenied' };
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="scoped-cors-status"]')).not.toBeNull();
        expect(component.scopedCors.label).toBe('Failed');
        expect(component.scopedCors.tooltip).toContain('AccessDenied');
    });

    // A backend from before the field, like a device connection, says nothing about CORS.
    it('shows no CORS status for a scoped result that carries none', () => {
        component.testResult = { mode: 'scoped', bucket: 'mybucket', prefix: 'team/' };
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="scoped-cors-status"]')).toBeNull();
    });

    it('stores scoped envelope on successful test', fakeAsync(() => {
        connSvc.testConnection.mockReturnValue(of({ mode: 'scoped', bucket: 'mybucket', prefix: 'team/' }));
        component.settingsForm.patchValue({
            connectionName: 'c1', accessKey: 'AK', secretKey: 'SK',
            serviceEndpoint: 'https://s3.example.com', bucketPath: 'mybucket/team/'
        });
        tick();
        component.testConnection();
        tick();
        expect(component.testedPositive).toBe(true);
        expect(component.testResult).toEqual({ mode: 'scoped', bucket: 'mybucket', prefix: 'team/' });
        expect(component.buckets).toEqual([]);
    }));

    it('falls back to buckets table on unscoped envelope', fakeAsync(() => {
        connSvc.testConnection.mockReturnValue(of({ mode: 'unscoped', buckets: [{ name: 'b1' }] }));
        component.settingsForm.patchValue({
            connectionName: 'c1', accessKey: 'AK', secretKey: 'SK',
            serviceEndpoint: 'https://s3.example.com', bucketPath: ''
        });
        tick();
        component.testConnection();
        tick();
        expect(component.buckets).toEqual([{ name: 'b1' }]);
    }));

    it('renders the scope line as s3://bucket/prefix', () => {
        component.testResult = { mode: 'scoped', bucket: 'mybucket', prefix: 'team/' };
        fixture.detectChanges();

        const uri = fixture.nativeElement.querySelector('[data-testid="scoped-test-result"] code');
        expect(uri.textContent).toBe('s3://mybucket/team/');
    });

    it('renders the scope line without a trailing slash when there is no prefix', () => {
        component.testResult = { mode: 'scoped', bucket: 'mybucket', prefix: '' };
        fixture.detectChanges();

        const uri = fixture.nativeElement.querySelector('[data-testid="scoped-test-result"] code');
        expect(uri.textContent).toBe('s3://mybucket');
    });

    it('renders no scope line for an unscoped result', () => {
        component.testResult = { mode: 'unscoped', buckets: [] };
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="scoped-test-result"]')).toBeNull();
    });

    // Until backend ships the envelope, the test endpoint still emits a raw S3Bucket[].
    // The cloud form must not regress unscoped users during that deploy window.
    it('accepts legacy raw S3Bucket[] from pre-envelope backend', fakeAsync(() => {
        connSvc.testConnection.mockReturnValue(of([{ name: 'b1' }, { name: 'b2' }] as any));
        component.settingsForm.patchValue({
            connectionName: 'c1', accessKey: 'AK', secretKey: 'SK',
            serviceEndpoint: 'https://s3.example.com', bucketPath: ''
        });
        tick();
        component.testConnection();
        tick();
        expect(component.testedPositive).toBe(true);
        expect(component.buckets).toEqual([{ name: 'b1' }, { name: 'b2' }]);
    }));

    it('maps fieldErrors onto controls on failed test', fakeAsync(() => {
        connSvc.testConnection.mockReturnValue(throwError(() => new HttpErrorResponse({
            status: 422, error: { fieldErrors: [{ field: 'bucketPath', errorCode: 'PREFIX_FORBIDDEN' }] },
        })));
        component.settingsForm.patchValue({
            connectionName: 'c1', accessKey: 'AK', secretKey: 'SK',
            serviceEndpoint: 'https://s3.example.com', bucketPath: 'mybucket/team/'
        });
        tick();
        component.testConnection();
        tick();
        expect(component.settingsForm.controls['bucketPath'].errors).toEqual({ PREFIX_FORBIDDEN: true });
    }));
});

// The cloud form's bucketPath field is gated by the SCOPED_CLOUD_CONNECTIONS_ENABLED
// feature flag because the backend hasn't shipped scoped-connection
// support yet. Once it does, the flag flips to true in environment.ts / .prod.ts.
// The component exposes a `scopedCloudEnabled` getter; the template uses *ngIf to
// gate the bucketPath field on that getter.
describe('S3ConnectionComponent (SCOPED_CLOUD_CONNECTIONS_ENABLED feature gate)', () => {
    let component: S3ConnectionComponent;
    let originalFeatures: any;

    beforeEach(() => {
        originalFeatures = environment.features;
        TestBed.configureTestingModule({
            imports: [ReactiveFormsModule, PasswordModule],
            declarations: [S3ConnectionComponent, S3ConnectionFieldsComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: DynamicS3ConnectionService, useValue: spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['updateConnection', 'createConnection', 'testConnection', 'setCorsForAllBuckets']) },
                { provide: MessageService, useValue: { add: () => { } } },
                { provide: AnalyticsService, useValue: analyticsStub() },
                { provide: DynamicDialogConfig, useValue: { data: { dialogRef: { close: () => { } } } } },
                { provide: DynamicDialogRef, useValue: { close: () => { } } }
            ]
        });
        component = TestBed.createComponent(S3ConnectionComponent).componentInstance;
    });

    afterEach(() => {
        (environment as any).features = originalFeatures;
    });

    it('scopedCloudEnabled is false when SCOPED_CLOUD_CONNECTIONS_ENABLED is unset (default for web)', () => {
        (environment as any).features = {};
        expect(component.scopedCloudEnabled).toBe(false);
    });

    it('scopedCloudEnabled is false when SCOPED_CLOUD_CONNECTIONS_ENABLED is explicitly off', () => {
        (environment as any).features = { SCOPED_CLOUD_CONNECTIONS_ENABLED: 'off' };
        expect(component.scopedCloudEnabled).toBe(false);
    });

    it('scopedCloudEnabled is true when SCOPED_CLOUD_CONNECTIONS_ENABLED is on', () => {
        (environment as any).features = { SCOPED_CLOUD_CONNECTIONS_ENABLED: 'on' };
        expect(component.scopedCloudEnabled).toBe(true);
    });

    // Reading the flag through FeaturesService is what lets a ?features= override reach it.
    it('scopedCloudEnabled follows FeaturesService, not the environment object', () => {
        (environment as any).features = {};
        vi.spyOn(TestBed.inject(FeaturesService), 'isEnabled').mockReturnValue(true);

        expect(component.scopedCloudEnabled).toBe(true);
    });
});

describe('S3ConnectionComponent (CORS outcomes)', () => {
    let component: S3ConnectionComponent;
    let connSvc: MockedObject<DynamicS3ConnectionService>;
    let messageService: MockedObject<MessageService>;

    const fillValidForm = () => {
        component.settingsForm.patchValue({
            connectionName: 'c1', accessKey: 'AK', secretKey: 'SK',
            serviceEndpoint: 'https://s3.example.com'
        });
    };

    beforeEach(() => {
        connSvc = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['testConnection', 'createConnection', 'updateConnection', 'setCorsForAllBuckets']);
        messageService = spyObj<MessageService>('MessageService', ['add']);

        TestBed.configureTestingModule({
            imports: [ReactiveFormsModule, PasswordModule],
            declarations: [S3ConnectionComponent, S3ConnectionFieldsComponent],
            providers: [
                { provide: DynamicS3ConnectionService, useValue: connSvc },
                { provide: MessageService, useValue: messageService },
                { provide: AnalyticsService, useValue: analyticsStub() },
                { provide: DynamicDialogConfig, useValue: { data: { dialogRef: {} } } },
                { provide: DynamicDialogRef, useValue: { close: () => { } } },
            ],
            schemas: [NO_ERRORS_SCHEMA],
        });
        component = TestBed.createComponent(S3ConnectionComponent).componentInstance;
        vi.spyOn(component, 'closeDialog').mockImplementation(() => undefined);
        component.ngOnInit();
    });

    // The create call is no longer retried, so the first 5xx is what the user gets. An empty
    // error branch leaves them looking at a filled form that did nothing.
    it('says so when the save fails', () => {
        connSvc.createConnection.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 502 })));
        component.settingsForm.patchValue({ connectionName: 'c1', accessKey: 'AK', secretKey: 'SK' });

        component.onSubmit();

        expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
        expect(component.saveInProgress).toBe(false);
    });

    it('says to sign in again when a save meets an ended session', () => {
        connSvc.createConnection.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 401 })));
        component.settingsForm.patchValue({ connectionName: 'c1', accessKey: 'AK', secretKey: 'SK' });

        component.onSubmit();

        expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({ summary: expect.stringContaining('Sign in again') }));
    });

    it('says to sign in again when a test meets an ended session', () => {
        connSvc.testConnection.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 401 })));
        component.settingsForm.patchValue({ connectionName: 'c1', accessKey: 'AK', secretKey: 'SK' });

        component.testConnection();

        expect(component.lastFailure).toContain('Sign in again');
    });

    it('shows a per-bucket failure toast and still re-tests after Apply CORS', () => {
        connSvc.setCorsForAllBuckets.mockReturnValue(of([
            { bucket: 'ok-bucket', status: 'CONFIGURED', error: null },
            { bucket: 'locked', status: 'FAILED', error: 'AccessDenied' },
        ] as CorsOutcome[]));
        const retest = vi.spyOn(component, 'testConnection').mockImplementation(() => undefined);
        component.settingsForm.patchValue({ connectionId: 'conn-1' });

        component.applyCORSRules();

        expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'error',
            summary: expect.stringContaining('locked: AccessDenied'),
        }));
        expect(retest).toHaveBeenCalled();
    });

    it('shows a success toast with counts when nothing failed', () => {
        connSvc.setCorsForAllBuckets.mockReturnValue(of([
            { bucket: 'a', status: 'CONFIGURED', error: null },
            { bucket: 'b', status: 'NOT_SUPPORTED', error: null },
        ] as CorsOutcome[]));
        vi.spyOn(component, 'testConnection').mockImplementation(() => undefined);

        component.applyCORSRules();

        expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'success',
            summary: expect.stringContaining('1 bucket(s) configured'),
        }));
    });

    it('keeps legacy behavior on an empty body from an old backend', () => {
        connSvc.setCorsForAllBuckets.mockReturnValue(of(null as any));
        const retest = vi.spyOn(component, 'testConnection').mockImplementation(() => undefined);

        component.applyCORSRules();

        expect(messageService.add).not.toHaveBeenCalled();
        expect(retest).toHaveBeenCalled();
    });

    it('surfaces FAILED outcomes after create, alongside the save toast', fakeAsync(() => {
        connSvc.createConnection.mockReturnValue(of({
            corsOutcomes: [
                { bucket: 'locked', status: 'FAILED', error: 'AccessDenied' },
            ] as CorsOutcome[],
            connectionId: 'conn-new',
        }));
        fillValidForm();
        tick();

        component.onSubmit();

        expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'success', summary: 'Saved!'
        }));
        expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'error',
            summary: expect.stringContaining('locked: AccessDenied'),
        }));
        expect(component.closeDialog).toHaveBeenCalled();
    }));

    // The save trigger (§6 of the design) reads this argument to decide what to check —
    // never by diffing the listing before and after the dialog opened.
    it('reports the created id to closeDialog', fakeAsync(() => {
        connSvc.createConnection.mockReturnValue(of({ corsOutcomes: [], connectionId: 'conn-new' }));
        fillValidForm();
        tick();

        component.onSubmit();

        expect(component.closeDialog).toHaveBeenCalledWith({ connectionId: 'conn-new' });
    }));

    it('reports no result when a legacy backend names no connection', fakeAsync(() => {
        connSvc.createConnection.mockReturnValue(of({ corsOutcomes: [] }));
        fillValidForm();
        tick();

        component.onSubmit();

        expect(component.closeDialog).toHaveBeenCalledWith(undefined);
    }));

    it('reports the edited id to closeDialog on a successful update', fakeAsync(() => {
        connSvc.updateConnection.mockReturnValue(of([]));
        fillValidForm();
        component.settingsForm.patchValue({ connectionId: 'conn-1' });
        tick();

        component.onSubmit();

        expect(component.closeDialog).toHaveBeenCalledWith({ connectionId: 'conn-1' });
    }));

    it('closes with no result on Cancel', () => {
        component.cancel();

        expect(component.closeDialog).toHaveBeenCalledWith();
    });

    it('does not close the dialog when the save fails', () => {
        connSvc.createConnection.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 502 })));
        component.settingsForm.patchValue({ connectionName: 'c1', accessKey: 'AK', secretKey: 'SK' });

        component.onSubmit();

        expect(connSvc.createConnection).toHaveBeenCalled();
        expect(component.closeDialog).not.toHaveBeenCalled();
    });

    it('does not add a CORS success toast on save when nothing failed', fakeAsync(() => {
        connSvc.createConnection.mockReturnValue(of({
            corsOutcomes: [
                { bucket: 'a', status: 'CONFIGURED', error: null },
            ] as CorsOutcome[],
            connectionId: 'conn-new',
        }));
        fillValidForm();
        tick();

        component.onSubmit();

        const summaries = vi.mocked(messageService.add).mock.calls.map(([m]) => m.summary);
        expect(summaries).toEqual(['Saved!']);
    }));

    it('surfaces FAILED outcomes after update too', fakeAsync(() => {
        connSvc.updateConnection.mockReturnValue(of([
            { bucket: 'locked', status: 'FAILED', error: 'AccessDenied' },
        ] as CorsOutcome[]));
        fillValidForm();
        component.settingsForm.patchValue({ connectionId: 'conn-1' });
        tick();

        component.onSubmit();

        expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'error',
            summary: expect.stringContaining('locked: AccessDenied'),
        }));
    }));

    it('saves before applying CORS when the form has unsaved edits', fakeAsync(() => {
        connSvc.updateConnection.mockReturnValue(of([
            { bucket: 'a', status: 'FAILED', error: 'AccessDenied' },
        ] as CorsOutcome[]));
        connSvc.setCorsForAllBuckets.mockReturnValue(of([
            { bucket: 'a', status: 'CONFIGURED', error: null },
        ] as CorsOutcome[]));
        vi.spyOn(component, 'testConnection').mockImplementation(() => undefined);
        fillValidForm();
        component.settingsForm.patchValue({ connectionId: 'conn-1' });
        tick();
        component.settingsForm.markAsDirty();

        component.applyCORSRules();
        tick();

        expectCalledBefore(connSvc.updateConnection, connSvc.setCorsForAllBuckets);
        // The save's own outcomes are discarded; only the follow-up call's are reported.
        expect(vi.mocked(messageService.add).mock.calls.map(([m]) => m.summary))
            .toEqual(['Saved!', expect.stringContaining('1 bucket(s) configured')]);
        expect(vi.mocked(connSvc.updateConnection).mock.lastCall[0]).toEqual(expect.objectContaining({ connectionId: 'conn-1', accessKey: 'AK', secretKey: 'SK' }));
        expect(component.settingsForm.pristine).toBe(true);
        expect(component.closeDialog).not.toHaveBeenCalled();
    }));

    it('applies CORS without saving when the form is untouched', fakeAsync(() => {
        connSvc.setCorsForAllBuckets.mockReturnValue(of([] as CorsOutcome[]));
        vi.spyOn(component, 'testConnection').mockImplementation(() => undefined);
        fillValidForm();
        component.settingsForm.patchValue({ connectionId: 'conn-1' });
        tick();

        component.applyCORSRules();
        tick();

        expect(connSvc.updateConnection).not.toHaveBeenCalled();
        expect(connSvc.setCorsForAllBuckets).toHaveBeenCalledWith('conn-1');
        expect(component.corsInProgress).toBe(false);
    }));

    it('does not apply CORS when the save fails', fakeAsync(() => {
        connSvc.updateConnection.mockReturnValue(throwError(() => ({
            error: { fieldErrors: [{ field: 'accessKey', errorCode: 'INVALID' }] }
        })));
        fillValidForm();
        component.settingsForm.patchValue({ connectionId: 'conn-1' });
        tick();
        component.settingsForm.markAsDirty();

        component.applyCORSRules();
        tick();

        expect(connSvc.setCorsForAllBuckets).not.toHaveBeenCalled();
        expect(component.settingsForm.controls['accessKey'].errors).toEqual({ INVALID: true });
        expect(component.settingsForm.dirty).toBe(true);
        expect(component.closeDialog).not.toHaveBeenCalled();
        expect(component.corsInProgress).toBe(false);
    }));

    it('reports only the save failure when it carries no error body', fakeAsync(() => {
        connSvc.updateConnection.mockReturnValue(throwError(() => ({ status: 403 })));
        fillValidForm();
        component.settingsForm.patchValue({ connectionId: 'conn-1' });
        tick();
        component.settingsForm.markAsDirty();

        component.applyCORSRules();
        tick();

        // An unguarded err.error.fieldErrors throws inside catchError, which adds the
        // CORS toast on top of the save-failure one.
        expect(vi.mocked(messageService.add).mock.calls.map(([m]) => m.summary))
            .toEqual([expect.stringContaining('Failed, please correct errors')]);
        expect(connSvc.setCorsForAllBuckets).not.toHaveBeenCalled();
    }));

    it('leaves the form pristine when CORS fails after a successful save', fakeAsync(() => {
        connSvc.updateConnection.mockReturnValue(of([] as CorsOutcome[]));
        connSvc.setCorsForAllBuckets.mockReturnValue(throwError(() => ({
            error: { message: 'AccessDenied' }
        })));
        const retest = vi.spyOn(component, 'testConnection').mockImplementation(() => undefined);
        fillValidForm();
        component.settingsForm.patchValue({ connectionId: 'conn-1' });
        tick();
        component.settingsForm.markAsDirty();

        component.applyCORSRules();
        tick();

        expect(component.settingsForm.pristine).toBe(true);
        expect(component.applyCorsLabel).toBe('Apply CORS');
        expect(component.corsInProgress).toBe(false);
        // The edit cleared the bucket table; without this the dialog says nothing
        // about the credentials it just persisted.
        expect(retest).toHaveBeenCalled();
        expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'error',
            summary: expect.stringContaining('(AccessDenied)'),
        }));
    }));

    it('refuses a dirty invalid form without calling either endpoint', fakeAsync(() => {
        fillValidForm();
        tick();
        component.settingsForm.patchValue({ connectionId: 'conn-1', connectionName: '' });
        component.settingsForm.markAsDirty();

        component.applyCORSRules();
        tick();

        expect(connSvc.updateConnection).not.toHaveBeenCalled();
        expect(connSvc.setCorsForAllBuckets).not.toHaveBeenCalled();
        expect(component.applyCorsLabel).toBe('Save & apply CORS');
    }));

    it('keeps edits typed while the save is still in flight', fakeAsync(() => {
        const put = new Subject<CorsOutcome[]>();
        connSvc.updateConnection.mockReturnValue(put.asObservable());
        connSvc.setCorsForAllBuckets.mockReturnValue(of([] as CorsOutcome[]));
        vi.spyOn(component, 'testConnection').mockImplementation(() => undefined);
        fillValidForm();
        component.settingsForm.patchValue({ connectionId: 'conn-1' });
        tick();
        component.settingsForm.markAsDirty();

        component.applyCORSRules();
        component.settingsForm.patchValue({ accessKey: 'AK-TYPED-DURING-SAVE' });
        component.settingsForm.markAsDirty();
        put.next([]);
        put.complete();
        tick();

        expect(component.settingsForm.dirty).toBe(true);
        expect(component.applyCorsLabel).toBe('Save & apply CORS');
    }));

    it('ignores a second click while the first save is still running', fakeAsync(() => {
        const put = new Subject<CorsOutcome[]>();
        connSvc.updateConnection.mockReturnValue(put.asObservable());
        connSvc.setCorsForAllBuckets.mockReturnValue(of([] as CorsOutcome[]));
        vi.spyOn(component, 'testConnection').mockImplementation(() => undefined);
        fillValidForm();
        component.settingsForm.patchValue({ connectionId: 'conn-1' });
        tick();
        component.settingsForm.markAsDirty();

        component.applyCORSRules();
        component.settingsForm.patchValue({ accessKey: 'AK-SECOND' });
        component.applyCORSRules();
        put.next([]);
        put.complete();
        tick();

        expect(connSvc.updateConnection).toHaveBeenCalledTimes(1);
    }));

    it('applies CORS on a pristine form even when it is invalid', () => {
        connSvc.setCorsForAllBuckets.mockReturnValue(of([] as CorsOutcome[]));
        vi.spyOn(component, 'testConnection').mockImplementation(() => undefined);
        component.settingsForm.patchValue({ connectionId: 'conn-1', connectionName: '' });

        expect(component.settingsForm.valid).toBe(false);
        expect(component.settingsForm.pristine).toBe(true);

        component.applyCORSRules();

        expect(connSvc.setCorsForAllBuckets).toHaveBeenCalledWith('conn-1');
    });
});

// Apply CORS's saveEdits() is a real write (it can change bucketPath, the very scope the
// exposure check reads) that never itself calls closeDialog — so if Cancel is what the user
// presses next, the trigger's rule ("check when a connection is saved") must still hold. These
// tests need the *real* closeDialog, not a spy on it, so they read what actually reached
// DynamicDialogRef.onClose — the same reason S3LocalConnectionComponent's spec uses a real ref
// rather than a bare `{ close() {} }`.
describe('S3ConnectionComponent (a save through Apply CORS is remembered by whatever closes the dialog next)', () => {
    let component: S3ConnectionComponent;
    let connSvc: MockedObject<DynamicS3ConnectionService>;
    let ref: DynamicDialogRef;
    let closedWith: unknown;

    beforeEach(fakeAsync(() => {
        connSvc = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['testConnection', 'createConnection', 'updateConnection', 'setCorsForAllBuckets']);
        ref = new DynamicDialogRef();
        closedWith = 'not closed';
        ref.onClose.subscribe(result => closedWith = result);

        TestBed.configureTestingModule({
            imports: [ReactiveFormsModule, CheckboxModule, PasswordModule],
            declarations: [S3ConnectionComponent, S3ConnectionFieldsComponent],
            providers: [
                { provide: DynamicS3ConnectionService, useValue: connSvc },
                { provide: MessageService, useValue: { add: () => { } } },
                { provide: AnalyticsService, useValue: analyticsStub() },
                { provide: DynamicDialogConfig, useValue: { data: { dialogRef: ref } } },
                { provide: DynamicDialogRef, useValue: ref },
            ],
            schemas: [NO_ERRORS_SCHEMA],
        });
        component = TestBed.createComponent(S3ConnectionComponent).componentInstance;
        component.ngOnInit();
        tick();
        component.settingsForm.patchValue({
            connectionId: 'conn-1', connectionName: 'c1', accessKey: 'AK', secretKey: 'SK',
            serviceEndpoint: 'https://s3.example.com'
        });
        tick();
        component.settingsForm.markAsDirty();
    }));

    it('reports the saved connection when Apply CORS succeeds and Cancel closes the dialog', fakeAsync(() => {
        connSvc.updateConnection.mockReturnValue(of([]));
        connSvc.setCorsForAllBuckets.mockReturnValue(of([]));
        vi.spyOn(component, 'testConnection').mockImplementation(() => undefined);

        component.applyCORSRules();
        tick();
        component.cancel();

        expect(closedWith).toEqual({ connectionId: 'conn-1' });
    }));

    it('reports nothing when Apply CORS fails to save, whatever closes the dialog next', fakeAsync(() => {
        connSvc.updateConnection.mockReturnValue(throwError(() => ({ error: { fieldErrors: [] } })));

        component.applyCORSRules();
        tick();
        component.cancel();

        expect(closedWith).toBeUndefined();
    }));

    it('reports nothing on Cancel when nothing was ever saved', fakeAsync(() => {
        component.cancel();

        expect(closedWith).toBeUndefined();
    }));

    it('still reports the submitted id through the normal Save-and-close path', fakeAsync(() => {
        connSvc.updateConnection.mockReturnValue(of([]));

        component.onSubmit();
        tick();

        expect(closedWith).toEqual({ connectionId: 'conn-1' });
    }));
});

describe('S3ConnectionComponent (Apply CORS on an invalid form)', () => {
    let component: S3ConnectionComponent;
    let connSvc: MockedObject<DynamicS3ConnectionService>;
    let messageService: MockedObject<MessageService>;

    beforeEach(() => {
        connSvc = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['testConnection', 'createConnection', 'updateConnection', 'setCorsForAllBuckets']);
        messageService = spyObj<MessageService>('MessageService', ['add']);

        TestBed.configureTestingModule({
            imports: [ReactiveFormsModule, PasswordModule],
            declarations: [S3ConnectionComponent, S3ConnectionFieldsComponent],
            providers: [
                { provide: DynamicS3ConnectionService, useValue: connSvc },
                { provide: MessageService, useValue: messageService },
                { provide: AnalyticsService, useValue: analyticsStub() },
                { provide: DynamicDialogConfig, useValue: { data: { dialogRef: {} } } },
                { provide: DynamicDialogRef, useValue: { close: () => { } } },
            ],
            schemas: [NO_ERRORS_SCHEMA],
        });
        component = TestBed.createComponent(S3ConnectionComponent).componentInstance;
        vi.spyOn(component, 'closeDialog').mockImplementation(() => undefined);
        component.ngOnInit();
    });

    it('still refuses a dirty form with a real validation error', () => {
        component.settingsForm.patchValue({
            connectionId: 'conn-1', connectionName: '', accessKey: 'AK', secretKey: 'SK',
            serviceEndpoint: 'https://s3.example.com'
        });
        component.settingsForm.markAsDirty();

        component.applyCORSRules();

        expect(connSvc.updateConnection).not.toHaveBeenCalled();
        expect(connSvc.setCorsForAllBuckets).not.toHaveBeenCalled();
        expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
    });
});

// What the account form shares with the device form: provider tiles, endpoint validation,
// the bucket-in-endpoint offer, a failure that outlives its toast, and analytics that say
// which provider and which step.
describe('S3ConnectionComponent (parity with the device form)', () => {
    let component: S3ConnectionComponent;
    let fixture: ComponentFixture<S3ConnectionComponent>;
    let connSvc: MockedObject<DynamicS3ConnectionService>;
    let analytics: MockedObject<AnalyticsService>;
    let messages: MockedObject<MessageService>;
    let scopedEnabled: boolean;
    let dialogData: any;

    const build = (connection: any = null) => {
        dialogData = { dialogRef: {}, connection };
        TestBed.configureTestingModule({
            imports: [ReactiveFormsModule, CheckboxModule, PasswordModule],
            declarations: [S3ConnectionComponent, S3ConnectionFieldsComponent],
            providers: [
                { provide: DynamicS3ConnectionService, useValue: connSvc },
                { provide: MessageService, useValue: messages },
                { provide: AnalyticsService, useValue: analytics },
                { provide: DynamicDialogConfig, useValue: { data: dialogData } },
                { provide: DynamicDialogRef, useValue: { close: () => { } } },
                { provide: FeaturesService, useValue: { isEnabled: (flag: string) => flag === 'SCOPED_CLOUD_CONNECTIONS_ENABLED' && scopedEnabled } },
            ],
            schemas: [NO_ERRORS_SCHEMA],
        });
        fixture = TestBed.createComponent(S3ConnectionComponent);
        component = fixture.componentInstance;
        vi.spyOn(component, 'closeDialog').mockImplementation(() => undefined);
    };

    const fillCredentials = () => component.settingsForm.patchValue({
        connectionName: 'c1', accessKey: 'AK', secretKey: 'SK',
    });

    const DO_BUCKET_URL = 'https://mybucket.nyc3.digitaloceanspaces.com';

    beforeEach(() => {
        connSvc = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['testConnection', 'createConnection', 'updateConnection', 'setCorsForAllBuckets']);
        analytics = analyticsStub();
        messages = spyObj<MessageService>('MessageService', ['add']);
        scopedEnabled = false;
    });

    it('tests a saved connection on opening, with no error toast', () => {
        connSvc.testConnection.mockReturnValue(of({ mode: 'unscoped', buckets: [] }));
        build({ connectionId: 'conn-1', connectionName: 'c1', accessKey: 'AK', secretKey: '****',
            type: ConnectionTypeEnum.cloud });
        component.ngOnInit();

        expect(connSvc.testConnection).toHaveBeenCalledTimes(1);
        expect(messages.add).not.toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
    });

    describe('provider', () => {
        it('starts on AWS, which needs no endpoint: blank is its global one', fakeAsync(() => {
            build();
            component.ngOnInit();
            tick();
            fillCredentials();
            tick();

            expect(component.activeTemplate.id).toBe('aws');
            expect(component.settingsForm.valid).toBe(true);
            expect(analytics.trackProviderSelected).toHaveBeenCalledWith('aws', 'default');
        }));

        it('opens on the provider the welcome page passed, and says so', fakeAsync(() => {
            build();
            dialogData.provider = 'r2';
            component.ngOnInit();
            fillCredentials();
            tick();

            expect(component.activeTemplate.id).toBe('r2');
            expect(component.settingsForm.controls['serviceEndpoint'].errors).toEqual({ required: true });
            expect(analytics.trackProviderSelected).toHaveBeenCalledTimes(1);
            expect(analytics.trackProviderSelected).toHaveBeenCalledWith('r2', 'welcome');
        }));

        it('requires an endpoint once a provider that has none of its own is picked', fakeAsync(() => {
            build();
            component.ngOnInit();
            fillCredentials();
            component.onProviderChange('r2');
            tick();

            expect(component.settingsForm.controls['serviceEndpoint'].errors).toEqual({ required: true });
            expect(analytics.trackProviderSelected).toHaveBeenCalledWith('r2', 'user');
        }));

        it('validates the endpoint the way the device form does', fakeAsync(() => {
            build();
            component.ngOnInit();
            component.onProviderChange('other');
            component.settingsForm.patchValue({ serviceEndpoint: 'ftp://storage.example.com' });
            tick();

            expect(component.settingsForm.controls['serviceEndpoint'].errors).toEqual({ invalidProtocol: true });
        }));

        it('infers the provider of a saved connection from its endpoint, and does not report a pick', () => {
            connSvc.testConnection.mockReturnValue(of({ mode: 'unscoped', buckets: [] }));
            build({ connectionId: 'id-1', connectionName: 'w', accessKey: 'AK', secretKey: '***',
                serviceEndpoint: 'https://s3.eu-central-1.wasabisys.com', type: ConnectionTypeEnum.cloud });
            component.ngOnInit();

            expect(component.activeTemplate.id).toBe('wasabi');
            expect(component.settingsForm.value.serviceEndpoint).toBe('https://s3.eu-central-1.wasabisys.com');
            expect(analytics.trackProviderSelected).not.toHaveBeenCalled();
        });

        // Opening a saved connection tests it unasked; counted as a click it inflates failures.
        it('marks the test it runs on opening a saved connection as auto', () => {
            connSvc.testConnection.mockReturnValue(of({ mode: 'unscoped', buckets: [] }));
            build({ connectionId: 'id-1', connectionName: 'w', accessKey: 'AK', secretKey: '***',
                serviceEndpoint: 'https://s3.eu-central-1.wasabisys.com', type: ConnectionTypeEnum.cloud });
            component.ngOnInit();

            expect(vi.mocked(connSvc.testConnection).mock.lastCall[2]).toEqual({ provider: 'wasabi', context: 'edit', auto: true });
        });

        it('opens the advanced options on a saved AWS connection that overrides its endpoint', () => {
            connSvc.testConnection.mockReturnValue(of({ mode: 'unscoped', buckets: [] }));
            build({ connectionId: 'id-1', connectionName: 'a', accessKey: 'AK', secretKey: '***',
                serviceEndpoint: 'https://s3.eu-west-1.amazonaws.com', type: ConnectionTypeEnum.cloud });
            component.ngOnInit();

            expect(component.activeTemplate.id).toBe('aws');
            expect(component.advancedExpanded).toBe(true);
        });

        it('opens the advanced options on a saved connection scoped to a bucket', () => {
            scopedEnabled = true;
            connSvc.testConnection.mockReturnValue(of({ mode: 'scoped', bucket: 'photos' } as any));
            build({ connectionId: 'id-1', connectionName: 'w', accessKey: 'AK', secretKey: '***',
                serviceEndpoint: 'https://s3.eu-central-1.wasabisys.com', bucketPath: 'photos',
                type: ConnectionTypeEnum.cloud });
            component.ngOnInit();

            expect(component.advancedExpanded).toBe(true);
        });

        it('opens the advanced options on a saved connection with a region of its own', () => {
            connSvc.testConnection.mockReturnValue(of({ mode: 'unscoped', buckets: [] }));
            build({ connectionId: 'id-1', connectionName: 'w', accessKey: 'AK', secretKey: '***',
                serviceEndpoint: 'https://s3.example.com', region: 'eu-cz-1', type: ConnectionTypeEnum.cloud });
            component.ngOnInit();

            expect(component.advancedExpanded).toBe(true);
        });

        describe('a test that answers after the form was edited', () => {
            let answer: Subject<any>;

            beforeEach(fakeAsync(() => {
                answer = new Subject<any>();
                connSvc.testConnection.mockReturnValueOnce(answer);
                build();
                component.ngOnInit();
                fillCredentials();
                tick();
                component.testConnection();
                component.settingsForm.patchValue({ accessKey: 'ANOTHER-KEY' });
            }));

            it('does not mark the new values as tested', () => {
                answer.next({ mode: 'unscoped', buckets: [{ name: 'b' }] });

                expect(component.testedPositive).toBe(false);
                expect(component.testResult).toBeNull();
                expect(component.buckets).toEqual([]);
            });

            it('does not blame the new values for the old ones\' failure', () => {
                answer.error({ status: 400, error: { errorCode: 'InvalidAccessKeyId', message: 'no such key' } });

                expect(component.testedNegative).toBe(false);
                expect(component.lastFailure).toBeNull();
                expect(component.settingsForm.valid).toBe(true);
            });

            it('leaves a newer test running', () => {
                connSvc.testConnection.mockReturnValueOnce(new Subject<any>());
                component.testConnection();

                answer.next({ mode: 'unscoped', buckets: [] });

                expect(component.testInProgress).toBe(true);
                expect(component.testedPositive).toBe(false);
            });
        });

        it('sends the region trimmed, and blank when the field is empty', fakeAsync(() => {
            connSvc.testConnection.mockReturnValue(new Subject<any>());
            build();
            component.ngOnInit();
            fillCredentials();
            tick();

            component.testConnection();
            expect(vi.mocked(connSvc.testConnection).mock.lastCall[0].region).toBe('');

            component.settingsForm.patchValue({ region: ' eu-cz-1 ' });
            tick();
            component.testConnection();
            expect(vi.mocked(connSvc.testConnection).mock.lastCall[0].region).toBe('eu-cz-1');
        }));

        it('refuses a region that is no plain region name before asking the server, and shows it', fakeAsync(() => {
            build();
            component.ngOnInit();
            fillCredentials();
            component.settingsForm.patchValue({ region: 'eu.cz' });
            tick();

            component.testConnection();

            expect(connSvc.testConnection).not.toHaveBeenCalled();
            expect(component.settingsForm.controls['region'].hasError('InvalidRegion')).toBe(true);
            expect(component.advancedExpanded).toBe(true);
        }));

        it('keeps Bucket / path under the advanced options for every provider', () => {
            scopedEnabled = true;
            build();
            component.ngOnInit();
            component.onProviderChange('wasabi');
            fixture.detectChanges();
            const el = fixture.nativeElement as HTMLElement;

            expect(el.querySelector('[data-testid="advanced-fieldset-toggle"]')).not.toBeNull();
            const advanced = el.querySelector<HTMLElement>('[data-testid="advanced-fieldset"]')!;
            expect(advanced.querySelector('#bucketPath')).not.toBeNull();
            expect(advanced.hidden).toBe(true);

            component.toggleAdvanced();
            fixture.detectChanges();
            expect(advanced.hidden).toBe(false);
        });

        it('never sends the provider, but reports it with the create', fakeAsync(() => {
            connSvc.createConnection.mockReturnValue(of({ corsOutcomes: [], connectionId: 'new-1' }));
            build();
            component.ngOnInit();
            component.onProviderChange('b2');
            fillCredentials();
            component.settingsForm.patchValue({ serviceEndpoint: 's3.us-west-001.backblazeb2.com' });
            tick();

            component.onSubmit();
            tick();

            const [payload, provider] = vi.mocked(connSvc.createConnection).mock.lastCall;
            expect('provider' in payload).toBe(false);
            expect(provider).toBe('b2');
        }));

        it('tells the test which provider and which step it is', fakeAsync(() => {
            connSvc.testConnection.mockReturnValue(of({ mode: 'unscoped', buckets: [] }));
            build();
            component.ngOnInit();
            fillCredentials();
            tick();

            component.testConnection();
            tick();

            const [payload, , attempt] = vi.mocked(connSvc.testConnection).mock.lastCall;
            expect('provider' in payload).toBe(false);
            expect(attempt).toEqual({ provider: 'aws', context: 'create', auto: false });
        }));
    });

    describe('a failed test', () => {
        const failWith = (fieldErrors: any[], provider?: {
            status: number;
            message: string | null;
        }) => new HttpErrorResponse({
            status: 422, error: { fieldErrors, httpStatus: 422, provider },
        });

        beforeEach(fakeAsync(() => {
            build();
            component.ngOnInit();
            fillCredentials();
            tick();
        }));

        // Not every field the server names lands on a control here, so without the line the failure vanishes.
        it('reads out a code that lands on no control', fakeAsync(() => {
            connSvc.testConnection.mockReturnValue(throwError(() => failWith([{ field: 'region', errorCode: 'AuthorizationHeaderMalformed' }])));

            component.testConnection();
            tick();

            expect(component.lastFailure).toBe('Signing region is incorrect: the storage asks for another region');
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('[data-testid="connection-last-failure"]')).not.toBeNull();
        }));

        it('quotes the provider for a code it has no wording for, never the bare code', fakeAsync(() => {
            connSvc.testConnection.mockReturnValue(throwError(() => failWith([{ field: null, errorCode: 'InvalidArgument' }], { status: 400, message: 'Invalid max-keys' })));

            component.testConnection();
            tick();

            expect(component.lastFailure).toBe('AWS refused the test. It said: “Invalid max-keys” (InvalidArgument · HTTP 400).');
            expect(messages.add).not.toHaveBeenCalledWith(expect.objectContaining({
                summary: expect.stringMatching('InvalidArgument'),
            }));
        }));

        it('suggests the provider an R2-shaped key belongs to once, under the key, not again as a hint', fakeAsync(() => {
            component.settingsForm.patchValue({ accessKey: '0123456789abcdef0123456789abcdef' });
            connSvc.testConnection.mockReturnValue(throwError(() => failWith([{ field: 'accessKey', errorCode: 'InvalidAccessKeyId' }], { status: 403, message: 'No such key' })));

            component.testConnection();
            tick();

            expect(component.advice.accessKey).toEqual(expect.objectContaining({ suggestedProvider: 'r2' }));
            expect(component.failureHint).toBeNull();
        }));

        it('drops the hint once the form changes', fakeAsync(() => {
            connSvc.testConnection.mockReturnValue(throwError(() => failWith([{ field: 'accessKey', errorCode: 'InvalidAccessKeyId' }], { status: 403, message: 'No such key' })));
            component.testConnection();
            tick();
            expect(component.failureHint).toBe('wrong-provider');

            component.settingsForm.patchValue({ accessKey: 'AKIAIOSFODNN6EXAMPLE' });

            expect(component.failureHint).toBeNull();
        }));

        it('lets the user test again after choosing another provider', fakeAsync(() => {
            connSvc.testConnection.mockReturnValue(throwError(() => failWith([{ field: 'accessKey', errorCode: 'InvalidAccessKeyId' }], { status: 403, message: 'No such key' })));
            component.testConnection();
            tick();
            expect(component.settingsForm.get('accessKey')!.errors).not.toBeNull();

            component.onProviderChange('r2');

            expect(component.settingsForm.get('accessKey')!.errors).toBeNull();
        }));

        it('names the status when the provider gave no reason', fakeAsync(() => {
            connSvc.testConnection.mockReturnValue(throwError(() => failWith([{ field: null, errorCode: 'StorageRejected' }], { status: 400, message: null })));

            component.testConnection();
            tick();

            expect(component.lastFailure)
                .toBe('AWS answered HTTP 400 without saying why. Check the endpoint and region, then test again.');
        }));

        it('marks the access key when R2 says it has the wrong length', fakeAsync(() => {
            component.onProviderChange('r2');
            component.settingsForm.patchValue({ serviceEndpoint: '0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com' });
            connSvc.testConnection.mockReturnValue(throwError(() => failWith([{ field: null, errorCode: 'InvalidArgument' }], { status: 400, message: 'Credential access key has length 64, should be 32' })));

            component.testConnection();
            tick();

            expect(component.settingsForm.controls['accessKey'].hasError('MalformedAccessKey')).toBe(true);
            // The field says what is wrong; the banner only points at it.
            expect(component.lastFailure).toBe('check the access key');
        }));

        it('reports the failure in the banner and the field, with no toast', fakeAsync(() => {
            connSvc.testConnection.mockReturnValue(throwError(() => failWith([{ field: 'accessKey', errorCode: 'InvalidAccessKeyId' }])));

            component.testConnection();
            tick();

            expect(component.lastFailure).toBe('check the access key');
            expect(messages.add).not.toHaveBeenCalled();
            expect(component.settingsForm.controls['accessKey'].errors).toEqual({ InvalidAccessKeyId: true });
        }));

        it('clears the line when the next test starts', fakeAsync(() => {
            connSvc.testConnection.mockReturnValue(throwError(() => failWith([{ field: 'accessKey', errorCode: 'InvalidAccessKeyId' }])));
            component.testConnection();
            tick();
            expect(component.lastFailure).not.toBeNull();

            connSvc.testConnection.mockReturnValue(new Subject<any>());
            component.settingsForm.patchValue({ accessKey: 'AK2' });
            tick();
            component.testConnection();

            expect(component.lastFailure).toBeNull();
        }));

        it('keeps the advanced options shut for a Bucket / path error while that field is switched off', fakeAsync(() => {
            connSvc.testConnection.mockReturnValue(throwError(() => failWith([{ field: 'bucketPath', errorCode: 'ListBucketsDenied' }])));

            component.testConnection();
            tick();

            expect(component.advancedExpanded).toBe(false);
        }));

        // Re-attaching a control re-runs its validators, which would drop the error the server set.
        it('keeps the error on Region when opening the advanced options shows it', fakeAsync(() => {
            component.settingsForm.patchValue({ region: 'us-east-1' });
            fixture.detectChanges();
            connSvc.testConnection.mockReturnValue(throwError(() => failWith([{ field: 'region', errorCode: 'WrongRegion' }])));

            component.testConnection();
            tick();
            fixture.detectChanges();

            expect(component.advancedExpanded).toBe(true);
            expect(component.settingsForm.controls['region'].hasError('WrongRegion')).toBe(true);
        }));

        it('leaves an empty Region free of a refusal it cannot fix', fakeAsync(() => {
            connSvc.testConnection.mockReturnValue(throwError(() => failWith([{ field: 'region', errorCode: 'WrongRegion' }])));

            component.testConnection();
            tick();

            expect(component.settingsForm.controls['region'].valid).toBe(true);
            expect(component.advancedExpanded).toBe(false);
        }));

        it('names the region the storage asks for when the server says which', fakeAsync(() => {
            const refusal = failWith([{ field: 'region', errorCode: 'WrongRegion' }]);
            refusal.error.regionMismatch = { signedRegion: 'us-east-1', expectedRegion: 'eu-cz-1' };
            connSvc.testConnection.mockReturnValue(throwError(() => refusal));

            component.testConnection();
            tick();

            expect(component.lastFailure).toContain('signed for region eu-cz-1');
        }));

        it('opens the advanced options when the error lands on Region', fakeAsync(() => {
            component.settingsForm.patchValue({ region: 'us-east-1' });
            connSvc.testConnection.mockReturnValue(throwError(() => failWith([{ field: 'region', errorCode: 'AuthorizationHeaderMalformed' }])));
            expect(component.advancedExpanded).toBe(false);

            component.testConnection();
            tick();

            expect(component.advancedExpanded).toBe(true);
        }));

        it('opens the advanced options when the error lands on Bucket / path', fakeAsync(() => {
            scopedEnabled = true;
            connSvc.testConnection.mockReturnValue(throwError(() => failWith([{ field: 'bucketPath', errorCode: 'ListBucketsDenied' }])));
            expect(component.advancedExpanded).toBe(false);

            component.testConnection();
            tick();

            expect(component.advancedExpanded).toBe(true);
        }));

        // AWS keeps the endpoint override under the advanced options, collapsed by default.
        it('opens the advanced options when the error lands on the AWS endpoint', fakeAsync(() => {
            connSvc.testConnection.mockReturnValue(throwError(() => failWith([{ field: 'serviceEndpoint', errorCode: 'UnknownHost' }])));
            expect(component.advancedExpanded).toBe(false);

            component.testConnection();
            tick();

            expect(component.advancedExpanded).toBe(true);
        }));
    });

    describe('bucket-in-endpoint offer', () => {
        // Accepting it writes the bucket into Bucket / path, which this form shows only with the flag.
        it('offers nothing while the Bucket / path field is hidden', fakeAsync(() => {
            build();
            component.ngOnInit();
            component.onProviderChange('do_spaces');
            component.settingsForm.patchValue({ serviceEndpoint: DO_BUCKET_URL });
            tick();
            fixture.detectChanges();

            expect(fixture.nativeElement.querySelector('app-endpoint-bucket-hint')).toBeNull();
            expect(analytics.trackBucketSplitSuggested).not.toHaveBeenCalled();
        }));

        it('offers the split, and counts it as an account offer, once the field is shown', fakeAsync(() => {
            scopedEnabled = true;
            build();
            component.ngOnInit();
            component.onProviderChange('do_spaces');
            component.settingsForm.patchValue({ serviceEndpoint: DO_BUCKET_URL });
            tick();
            fixture.detectChanges();

            expect(fixture.nativeElement.querySelector('app-endpoint-bucket-hint')).not.toBeNull();
            expect(analytics.trackBucketSplitSuggested).toHaveBeenCalledTimes(1);
            expect(analytics.trackBucketSplitSuggested).toHaveBeenCalledWith(ConnectionTypeEnum.cloud);
        }));

        it('moves the bucket into Bucket / path when accepted', fakeAsync(() => {
            scopedEnabled = true;
            build();
            component.ngOnInit();
            component.onProviderChange('do_spaces');
            component.settingsForm.patchValue({ serviceEndpoint: DO_BUCKET_URL });
            tick();

            component.applyEndpointBucketSplit(component.bucketOffer.hint!, 'hint');

            expect(component.settingsForm.value.serviceEndpoint).toBe('https://nyc3.digitaloceanspaces.com');
            expect(component.settingsForm.value.bucketPath).toBe('mybucket');
            expect(analytics.trackBucketSplitApplied).toHaveBeenCalledWith('hint', ConnectionTypeEnum.cloud);
        }));
    });

    // A password manager would otherwise offer to save the secret, or fill a saved password into it.
    it('keeps password managers off the secret key', () => {
        build();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('input#secretKey').getAttribute('autocomplete')).toBe('new-password');
    });

    it('marks the buttons the e2e suite drives', () => {
        build();
        component.ngOnInit();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="connection-test-button"]')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="connection-save-button"]')).not.toBeNull();
    });
});
