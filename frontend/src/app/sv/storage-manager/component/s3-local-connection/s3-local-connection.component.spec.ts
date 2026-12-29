import type { MockedObject } from 'vitest';
import { LocalDisk } from '../../../../service/runtime/local-disk';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { PROVIDER_TEMPLATES } from '@stream-vessel/s3-endpoint-kit';
import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ConnectionTestHintComponent } from '../connection-hints/connection-test-hint.component';
import { ReactiveFormsModule } from '@angular/forms';
import { S3ConnectionFieldsComponent } from '../s3-connection-fields/s3-connection-fields.component';
import { S3LocalConnectionComponent } from './s3-local-connection.component';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { S3StateService } from '../../service/s3-state.service';
import { S3LocalConnectionService } from '../../connectors/s3/extension/s3-local-connection.service';
import { S3BackendConnectionService } from '../../connectors/s3/backend/s3-backend-connection.service';
import { AuthService } from '../../../../service/auth.service';
import { MessageService } from 'primeng/api';
import { DialogService, DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { AnalyticsService } from '../../../../service/analytics.service';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { of, Subject, throwError } from 'rxjs';
import { By } from '@angular/platform-browser';
import { HostAccessService } from '../../service/host-access.service';
import { BucketRegionCacheService } from '../../connectors/s3/extension/bucket-region-cache.service';
import { TestConnectionResult } from '../../service/dto/TestConnectionResult';
import { FeaturesService } from '../../../../service/features.service';
import { environment } from '../../../../../environments/environment';
import { ConnectionAttemptRecorder } from '../../service/connection-attempt-recorder';
import { ConnectionIssueReportService } from '../../service/connection-issue-report.service';
import { PasswordModule } from 'primeng/password';
import { errorTranslations } from '../../../common/components/validation-error/error-translations';
import { spyObj } from '../../../../../testing/spy-obj';
import { MessageModule } from 'primeng/message';
import { ButtonModule } from 'primeng/button';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { ProviderTilesComponent } from '../provider-tiles/provider-tiles.component';
import { AssumeRoleSectionComponent } from '../assume-role-section/assume-role-section.component';
import { EndpointBucketHintComponent } from '../../common/endpoint-bucket/endpoint-bucket-hint.component';

// What the dialog tracks; both TestBeds below spy on all of it.
const DIALOG_EVENTS = [
    'trackConnectionCreate', 'trackConnectionUpdate', 'trackConnectionTestFailed', 'trackConnectionTestSucceeded',
    'trackProviderSelected', 'trackBucketSplitApplied', 'trackBucketSplitSuggested', 'trackBucketSplitDismissed',
    'trackConnectionReportOffered',
] as const;

function grantedHostAccess() {
    const hostAccess = spyObj<HostAccessService>('HostAccessService', ['ensureFor', 'isGranted']);
    hostAccess.ensureFor.mockResolvedValue(true);
    hostAccess.isGranted.mockResolvedValue(true);
    return hostAccess;
}

interface DialogDeps {
    local: unknown; backend: unknown; message: unknown; dialogConfig: unknown;
    dialog: unknown; report: unknown; analytics: unknown; hostAccess: unknown;
}

/** The dialog's providers, with the given fakes in place of its services. */
function dialogProviders(deps: DialogDeps) {
    return [
        DynamicS3ConnectionService,
        { provide: S3LocalConnectionService, useValue: deps.local },
        { provide: S3BackendConnectionService, useValue: deps.backend },
        { provide: AuthService, useValue: { isUserLoggedIn: () => of(true) } },
        { provide: MessageService, useValue: deps.message },
        { provide: DynamicDialogConfig, useValue: deps.dialogConfig },
        { provide: DialogService, useValue: deps.dialog },
        { provide: ConnectionIssueReportService, useValue: deps.report },
        { provide: AnalyticsService, useValue: deps.analytics },
        { provide: HostAccessService, useValue: deps.hostAccess },
        // Real DynamicS3ConnectionService above pulls in S3StateService,
        // whose KeyValueStorage dep is only bound in RuntimeModule.
        { provide: S3StateService, useValue: { clearConnectionState: () => Promise.resolve() } },
        { provide: BucketRegionCacheService, useValue: { clearConnection: () => Promise.resolve() } },
        // Bound in RuntimeModule too; only asked whether This PC is listed.
        { provide: LocalDisk, useValue: { available: false } },
    ];
}

describe('S3LocalConnectionComponent', () => {
    let component: S3LocalConnectionComponent;
    let fixture: ComponentFixture<S3LocalConnectionComponent>;
    let analyticsService: MockedObject<AnalyticsService>;
    let localConnectionService: MockedObject<S3LocalConnectionService>;
    let backendConnectionService: MockedObject<S3BackendConnectionService>;
    let messageService: MockedObject<MessageService>;
    let hostAccessSpy: MockedObject<HostAccessService>;
    let dialogService: MockedObject<DialogService>;
    let reportService: MockedObject<ConnectionIssueReportService>;
    let recorder: ConnectionAttemptRecorder;

    const mockConnection: S3Connection = {
        connectionName: 'Test',
        accessKey: 'key',
        secretKey: 'secret',
        serviceEndpoint: 's3.example.com',
        type: ConnectionTypeEnum.local
    };

    const mockDialogConfig = {
        data: {
            // A real ref, not a bare `{ close() {} }`: closeDialog() invokes
            // `DynamicDialogRef.prototype.close.apply(...)`, which touches the instance's own
            // `_onClose` Subject. A stub without it throws asynchronously out of the subscribe.
            dialogRef: new DynamicDialogRef(),
            connection: null
        }
    };

    beforeEach(() => {
        analyticsService = spyObj<AnalyticsService>('AnalyticsService', [...DIALOG_EVENTS]);
        localConnectionService = spyObj<S3LocalConnectionService>('S3LocalConnectionService', ['createConnection', 'updateConnection', 'testConnection']);
        backendConnectionService = spyObj<S3BackendConnectionService>('S3BackendConnectionService', [
            'createConnection', 'updateConnection', 'testConnection', 'deleteConnection', 'getConnections', 'getConnection', 'getBuckets',
            'setCorsForAllBuckets'
        ]);
        messageService = spyObj<MessageService>('MessageService', ['add']);
        hostAccessSpy = grantedHostAccess();
        dialogService = spyObj<DialogService>('DialogService', ['open']);
        // Never the real service here: its field initializers inject HttpClient and
        // RuntimeInfo, neither of which this TestBed binds.
        reportService = spyObj<ConnectionIssueReportService>('ConnectionIssueReportService', ['build']);
        reportService.build.mockImplementation((attempts: any[]) => ({ attempts } as any));

        TestBed.configureTestingModule({
            imports: [ReactiveFormsModule, PasswordModule, ToggleSwitchModule],
            declarations: [S3LocalConnectionComponent, S3ConnectionFieldsComponent, ConnectionTestHintComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: dialogProviders({
                local: localConnectionService, backend: backendConnectionService, message: messageService,
                dialogConfig: mockDialogConfig, dialog: dialogService, report: reportService,
                analytics: analyticsService, hostAccess: hostAccessSpy,
            }),
        });

        // Reset shared dialog config between tests so mutations in one test don't bleed into others
        mockDialogConfig.data.connection = null;
        delete (mockDialogConfig.data as any).provider;

        fixture = TestBed.createComponent(S3LocalConnectionComponent);
        component = fixture.componentInstance;
        recorder = fixture.debugElement.injector.get(ConnectionAttemptRecorder);
        vi.spyOn(component, 'closeDialog').mockImplementation(() => undefined);
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    // A password manager would otherwise offer to save the secret, or fill a saved password into it.
    it('keeps password managers off the secret key', () => {
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('input#secretKey').getAttribute('autocomplete')).toBe('new-password');
    });

    // handleError marks the offending control invalid, so a repeat press without an
    // edit is an invalid-form attempt, not a failure. Patching bucketPath re-runs that
    // control's validators, which is what the user editing the field would do.
    const failTestWith = async (name: string, over: Partial<S3Connection> = {}) => {
        const err: any = new Error(name);
        err.name = name;
        localConnectionService.testConnection.mockReturnValue(throwError(() => err));
        component.settingsForm.patchValue({ ...mockConnection, bucketPath: '', ...over });
        await component.testConnection();
    };

    describe('onSubmit() — create new connection', () => {
        it('should track s3_connection_create with local type and provider on save', () => {
            localConnectionService.createConnection.mockReturnValue(of({ corsOutcomes: [], connectionId: 'local-1' }));
            component.settingsForm.patchValue({
                connectionId: null,
                ...mockConnection
            });

            component.onSubmit();

            expect(analyticsService.trackConnectionCreate).toHaveBeenCalledWith(ConnectionTypeEnum.local, 'aws', false, false);
        });

        it('forwards selected provider to s3_connection_create', () => {
            localConnectionService.createConnection.mockReturnValue(of({ corsOutcomes: [], connectionId: 'local-1' }));
            component.ngOnInit();
            component.onProviderChange('minio');
            component.settingsForm.patchValue({
                connectionId: null,
                connectionName: 'My MinIO',
                accessKey: 'k',
                secretKey: 's',
                serviceEndpoint: 'https://minio.example.com'
            });

            component.onSubmit();

            expect(analyticsService.trackConnectionCreate).toHaveBeenCalledWith(ConnectionTypeEnum.local, 'minio', false, false);
        });

        // The save trigger (§6 of the design) reads this argument to decide what to check —
        // never by diffing the listing before and after the dialog opened.
        it('reports the created id to closeDialog', () => {
            localConnectionService.createConnection.mockReturnValue(of({ corsOutcomes: [], connectionId: 'local-1' }));
            component.settingsForm.patchValue({ connectionId: null, ...mockConnection });

            component.onSubmit();

            expect(component.closeDialog).toHaveBeenCalledWith({ connectionId: 'local-1' });
        });

        it('reports no result when the create fails', () => {
            localConnectionService.createConnection.mockReturnValue(throwError(() => new Error('boom')));
            component.settingsForm.patchValue({ connectionId: null, ...mockConnection });

            component.onSubmit();

            expect(component.closeDialog).not.toHaveBeenCalled();
        });

        it('closes with no result on Cancel', () => {
            component.cancel();

            expect(component.closeDialog).toHaveBeenCalledWith();
        });
    });

    describe('onSubmit() — update existing connection', () => {
        it('should track connection_update with local type on save', () => {
            const existing = { ...mockConnection, connectionId: 'existing-id' };
            localConnectionService.updateConnection.mockReturnValue(of([]));
            component.settingsForm.patchValue(existing);

            component.onSubmit();

            expect(analyticsService.trackConnectionUpdate).toHaveBeenCalledWith(ConnectionTypeEnum.local, false, false);
        });

        // updateConnection's pipeline clears the bucket-region cache after the save, a
        // microtask beyond the plain `of(...)` the mock returns, so the assertion needs a tick.
        it('reports the edited id to closeDialog on a successful update', fakeAsync(() => {
            const existing = { ...mockConnection, connectionId: 'existing-id' };
            localConnectionService.updateConnection.mockReturnValue(of([]));
            component.settingsForm.patchValue(existing);

            component.onSubmit();
            tick();

            expect(component.closeDialog).toHaveBeenCalledWith({ connectionId: 'existing-id' });
        }));

        it('does not close the dialog when the update fails', fakeAsync(() => {
            const existing = { ...mockConnection, connectionId: 'existing-id' };
            localConnectionService.updateConnection.mockReturnValue(throwError(() => ({ error: { fieldErrors: [] } })));
            component.settingsForm.patchValue(existing);

            component.onSubmit();
            tick();

            expect(component.closeDialog).not.toHaveBeenCalled();
        }));
    });

    describe('testConnection()', () => {
        it('should track s3_connection_test_failed with local type on error', async () => {
            localConnectionService.testConnection.mockReturnValue(throwError(() => ({ name: 'HostNameError', message: 'fail' })));
            component.settingsForm.patchValue(mockConnection);

            await component.testConnection();

            expect(analyticsService.trackConnectionTestFailed)
                .toHaveBeenCalledWith(ConnectionTypeEnum.local, 'HostNameError', 'aws', 'create', expect.objectContaining({ auto: false }));
        });

        // ngOnInit auto-tests a saved connection, so these failures arrive without any
        // provider_selected. Tagging them keeps them out of the new-connection funnel.
        it('marks the auto-test of a saved connection as an edit', async () => {
            localConnectionService.testConnection.mockReturnValue(throwError(() => ({ name: 'HostNameError', message: 'fail' })));
            mockDialogConfig.data.connection = { ...mockConnection, connectionId: 'c1' };

            component.ngOnInit();
            await fixture.whenStable();

            expect(analyticsService.trackConnectionTestFailed)
                .toHaveBeenCalledWith(ConnectionTypeEnum.local, 'HostNameError', 'other', 'edit', expect.objectContaining({ auto: true }));
        });

        // A retry that quietly succeeds in another region must not leave the typed one to
        // be saved; and adopting it must not reset the tested state it came from.
        it('adopts the region the test succeeded in without un-greening the test', async () => {
            localConnectionService.testConnection.mockReturnValue(of({ mode: 'unscoped' as const, buckets: [], region: 'eu-central-1' }));
            component.settingsForm.patchValue({ ...mockConnection, region: 'us-east-1' });

            await component.testConnection();

            expect(component.settingsForm.value.region).toBe('eu-central-1');
            expect(component.testedPositive).toBe(true);
        });

        // The error path already ignores a response for a form the user has moved on from;
        // a silent region write from a stale success would be worse than the toast it avoids.
        it('does not adopt a region from a test the form has moved on from', async () => {
            component.ngOnInit();
            const late = new Subject<TestConnectionResult>();
            localConnectionService.testConnection.mockReturnValue(late.asObservable());
            component.settingsForm.patchValue({ ...mockConnection, region: '' });
            await component.testConnection();

            component.settingsForm.patchValue({ region: 'ap-southeast-1' });
            late.next({ mode: 'unscoped', buckets: [], region: 'eu-central-1' });

            expect(component.settingsForm.value.region).toBe('ap-southeast-1');
            expect(component.testedPositive).toBe(false);
            expect(component.testResult).toBeNull();
        });

        it('does not blame the edited values for a failure of the ones before', async () => {
            component.ngOnInit();
            const late = new Subject<TestConnectionResult>();
            localConnectionService.testConnection.mockReturnValue(late.asObservable());
            component.settingsForm.patchValue(mockConnection);
            await component.testConnection();

            component.settingsForm.patchValue({ accessKey: 'ANOTHER-KEY' });
            late.error(Object.assign(new Error('no such key'), { name: 'InvalidAccessKeyId' }));

            expect(component.testedNegative).toBe(false);
            expect(component.lastFailure).toBeNull();
            expect(component.settingsForm.valid).toBe(true);
        });

        it('leaves the region alone when the test reports none', async () => {
            localConnectionService.testConnection.mockReturnValue(of({ mode: 'unscoped' as const, buckets: [] }));
            component.settingsForm.patchValue({ ...mockConnection, region: 'us-east-1' });

            await component.testConnection();

            expect(component.settingsForm.value.region).toBe('us-east-1');
        });

        // The endpoint says wasabi; the tile says MinIO. The tile wins, or MinIO's
        // failures land under a provider the user never picked.
        it('reports the selected provider, not one the endpoint suggests', async () => {
            localConnectionService.testConnection.mockReturnValue(throwError(() => ({ name: 'HostNameError', message: 'fail' })));
            component.ngOnInit();
            component.onProviderChange('minio');
            component.settingsForm.patchValue({ ...mockConnection, serviceEndpoint: 's3.wasabisys.com' });

            await component.testConnection();

            expect(analyticsService.trackConnectionTestFailed)
                .toHaveBeenCalledWith(ConnectionTypeEnum.local, 'HostNameError', 'minio', 'create', expect.any(Object));
        });
    });

    describe('handleError phase mapping (scoped probe)', () => {
        beforeEach(() => {
            component.ngOnInit();
            component.settingsForm.patchValue({
                ...mockConnection,
                bucketPath: 'mybucket/team/'
            });
        });

        // RunPod refuses a wrong signing region as a 401 AccessDenied that names the right one.
        it('a region refusal marks the region and names the region the storage asks for', async () => {
            component.settingsForm.patchValue({ serviceEndpoint: 's3api-eu-cz-1.runpod.io', region: 'us-east-1' });
            localConnectionService.testConnection.mockReturnValue(throwError(() => ({
                name: 'AccessDenied', $metadata: { httpStatusCode: 401 },
                message: "the authorization header is malformed; the region 'us-east-1' is wrong; expecting 'eu-cz-1'",
            })));
            await component.testConnection();
            expect(component.settingsForm.controls['region'].errors).toEqual({ AuthorizationHeaderMalformed: true });
            expect(component.lastFailure).toContain('set its Region to eu-cz-1');
        });

        it('NoSuchBucket → bucketPath / NoSuchBucket', async () => {
            localConnectionService.testConnection.mockReturnValue(throwError(() => ({ name: 'NoSuchBucket', message: 'gone' })));
            await component.testConnection();
            expect(component.settingsForm.controls['bucketPath'].errors)
                .toEqual({ NoSuchBucket: { message: 'No bucket named “mybucket” on this account. Check the spelling.' } });
            expect(component.lastFailure).toBe('check the bucket / path');
        });

        // Off AWS there is no trust policy to check, and the role ARN may be blank by design.
        it('AccessDenied + phase=assume-role off AWS names STS, not a trust policy, and leaves roleArn alone', async () => {
            component.onProviderChange('minio');
            component.settingsForm.patchValue({ ...mockConnection, serviceEndpoint: 'minio.example.com:9000', bucketPath: '' });
            component.settingsForm.get('assumeRole').setValue(true);
            component.onAssumeRoleToggle();
            localConnectionService.testConnection.mockReturnValue(throwError(() => ({ name: 'AccessDenied', phase: 'assume-role', message: 'denied' })));
            await component.testConnection();
            expect(component.lastFailure).toContain('refused to issue temporary credentials');
            expect(component.lastFailure).not.toContain('trust policy');
            expect(component.settingsForm.controls['roleArn'].errors).toBeNull();
        });

        // Ceph roles carry their own assume-role policy, so the role is what to check.
        it('AccessDenied + phase=assume-role on Ceph points at the role and marks roleArn', async () => {
            component.onProviderChange('ceph');
            component.settingsForm.patchValue({ ...mockConnection, serviceEndpoint: 'rgw.example.internal:7480', bucketPath: '' });
            component.settingsForm.get('assumeRole').setValue(true);
            component.onAssumeRoleToggle();
            component.settingsForm.patchValue({ roleArn: 'arn:aws:iam:::role/backup' });
            localConnectionService.testConnection.mockReturnValue(throwError(() => ({ name: 'AccessDenied', phase: 'assume-role', message: 'denied' })));
            await component.testConnection();
            expect(component.lastFailure).toContain('assume-role policy on the cluster');
            expect(component.settingsForm.controls['roleArn'].errors).toEqual({ AssumeRoleDenied: true });
        });

        it('tests again after a role refusal without the Role ARN being edited', async () => {
            component.onProviderChange('ceph');
            component.settingsForm.patchValue({ ...mockConnection, serviceEndpoint: 'rgw.example.internal:7480', bucketPath: '' });
            component.settingsForm.get('assumeRole').setValue(true);
            component.onAssumeRoleToggle();
            component.settingsForm.patchValue({ roleArn: 'arn:aws:iam:::role/backup' });
            localConnectionService.testConnection.mockReturnValue(throwError(() => ({ name: 'AccessDenied', phase: 'assume-role', message: 'denied' })));
            await component.testConnection();
            expect(component.settingsForm.controls['roleArn'].errors).toEqual({ AssumeRoleDenied: true });

            localConnectionService.testConnection.mockReturnValue(of({ mode: 'unscoped', buckets: [] } as any));
            await component.testConnection();
            expect(localConnectionService.testConnection).toHaveBeenCalledTimes(2);
            expect(component.settingsForm.controls['roleArn'].errors).toBeNull();
        });

        it('MalformedPolicyDocumentException marks roleArn without the AWS-shaped ARN example', async () => {
            component.onProviderChange('ceph');
            component.settingsForm.patchValue({ ...mockConnection, serviceEndpoint: 'rgw.example.internal:7480', bucketPath: '' });
            component.settingsForm.get('assumeRole').setValue(true);
            component.onAssumeRoleToggle();
            component.settingsForm.patchValue({ roleArn: 'arn:aws:iam:::role/backup' });
            localConnectionService.testConnection.mockReturnValue(throwError(() => ({ name: 'MalformedPolicyDocumentException', phase: 'assume-role', message: 'bad' })));
            await component.testConnection();
            expect(component.settingsForm.controls['roleArn'].errors).toEqual({ RoleArnRejected: true });
        });

        it('AccessDenied + phase=head-bucket → bucketPath / BucketForbidden', async () => {
            localConnectionService.testConnection.mockReturnValue(throwError(() => ({ name: 'AccessDenied', phase: 'head-bucket', message: 'denied' })));
            await component.testConnection();
            expect(component.settingsForm.controls['bucketPath'].errors).toEqual({ BucketForbidden: true });
        });

        it('quotes the provider for an error with no wording of its own', async () => {
            localConnectionService.testConnection.mockReturnValue(throwError(() => ({
                name: 'InvalidArgument', message: 'Invalid max-keys', $metadata: { httpStatusCode: 400 },
            })));
            await component.testConnection();
            expect(component.lastFailure).toContain('refused the test. It said: “Invalid max-keys” (InvalidArgument · HTTP 400)');
        });

        it('marks the access key when R2 says it has the wrong length', async () => {
            localConnectionService.testConnection.mockReturnValue(throwError(() => ({
                name: 'InvalidArgument', message: 'Credential access key has length 64, should be 32',
                $metadata: { httpStatusCode: 400 },
            })));
            await component.testConnection();
            expect(component.settingsForm.controls['accessKey'].hasError('MalformedAccessKey')).toBe(true);
        });

        it('BucketForbidden message no longer mentions s3:HeadBucket', async () => {
            localConnectionService.testConnection.mockReturnValue(throwError(() => ({ name: 'AccessDenied', phase: 'head-bucket', message: 'denied' })));
            await component.testConnection();
            expect(component.lastFailure).not.toContain('s3:HeadBucket');
            expect(component.lastFailure).toContain('s3:ListBucket');
            expect(messageService.add).not.toHaveBeenCalled();
        });

        it('AccessDenied + phase=list-objects → bucketPath / PrefixForbidden', async () => {
            localConnectionService.testConnection.mockReturnValue(throwError(() => ({ name: 'AccessDenied', phase: 'list-objects', message: 'denied' })));
            await component.testConnection();
            expect(component.settingsForm.controls['bucketPath'].errors).toEqual({ PrefixForbidden: true });
        });

        it('AccessDenied + phase=assume-role + assumeRole=true → roleArn / AssumeRoleDenied', async () => {
            component.settingsForm.patchValue({
                assumeRole: true,
                roleArn: 'arn:aws:iam::123456789012:role/MyRole'
            });
            component.onAssumeRoleToggle();
            localConnectionService.testConnection.mockReturnValue(throwError(() => ({ name: 'AccessDenied', phase: 'assume-role', message: 'denied' })));
            await component.testConnection();
            expect(component.settingsForm.controls['roleArn'].errors).toEqual({ AssumeRoleDenied: true });
        });
    });

    describe('provider control', () => {
        it('defaults provider to aws', () => {
            component.ngOnInit();
            expect(component.settingsForm.value.provider).toBe('aws');
        });

        it('selecting minio sets pathStyle=true and clears region', () => {
            component.ngOnInit();
            component.onProviderChange('minio');
            expect(component.settingsForm.value.pathStyle).toBe(true);
            expect(component.settingsForm.value.region).toBe('');
        });

        // A fresh form is already empty, so the guard has to start from a typed endpoint.
        it('switching to any provider clears a typed endpoint', () => {
            for (const t of PROVIDER_TEMPLATES) {
                component.onProviderChange(t.id === 'aws' ? 'minio' : 'aws');
                component.settingsForm.patchValue({ serviceEndpoint: 'https://typed.example.com' });
                component.onProviderChange(t.id);
                expect(component.settingsForm.value.serviceEndpoint, t.id).toBe('');
            }
        });

        // ngOnInit must already have run, or the first detectChanges re-derives activeTemplate
        // from the form and hides an onProviderChange that forgot to set it.
        it('shows the active provider host shape as the endpoint placeholder', () => {
            fixture.detectChanges();
            component.onProviderChange('wasabi');
            fixture.detectChanges();

            const input: HTMLInputElement = fixture.nativeElement.querySelector('#serviceEndpoint');
            expect(input.placeholder).toBe('s3.<region>.wasabisys.com');
        });

        it('shows no placeholder for a provider without a host shape', () => {
            fixture.detectChanges();
            component.onProviderChange('minio');
            fixture.detectChanges();

            const input: HTMLInputElement = fixture.nativeElement.querySelector('#serviceEndpoint');
            expect(input.placeholder).toBe('');
        });

        it('offers the provider host shape in the endpoint tooltip when there is one', () => {
            component.onProviderChange('r2');
            expect(component.endpointTooltip).toContain('<account-id>.r2.cloudflarestorage.com');
            expect(component.endpointTooltip).not.toContain('example.com');
        });

        it('keeps the generic endpoint tooltip for a provider without a host shape', () => {
            component.onProviderChange('minio');
            expect(component.endpointTooltip).toContain('example.com');
        });

        it('fires provider_selected analytics on change', () => {
            component.ngOnInit();
            component.onProviderChange('minio');
            expect(analyticsService.trackProviderSelected).toHaveBeenCalledWith('minio', 'user');
        });

        it('does not fire provider_selected again when the value is unchanged', () => {
            component.ngOnInit();
            analyticsService.trackProviderSelected.mockClear();
            component.onProviderChange('aws');
            expect(analyticsService.trackProviderSelected).not.toHaveBeenCalled();
        });

        // The denominator for the default: without this an AWS user who never switches
        // is absent from the provider funnel entirely.
        it('fires provider_selected for the starting provider when opening a new connection', () => {
            component.ngOnInit();
            expect(analyticsService.trackProviderSelected).toHaveBeenCalledTimes(1);
            expect(analyticsService.trackProviderSelected).toHaveBeenCalledWith('aws', 'default');
        });

        // Reads the form rather than reporting a literal 'aws' — otherwise a dialog that
        // ever opens on another provider would misreport it.
        it('reports the form value, not the aws literal, as the starting provider', () => {
            component.settingsForm.patchValue({ provider: 'b2' });

            component.ngOnInit();

            expect(analyticsService.trackProviderSelected).toHaveBeenCalledTimes(1);

            expect(analyticsService.trackProviderSelected).toHaveBeenCalledWith('b2', 'default');
        });

        // A tile on the welcome page: the form opens on it, with its defaults, as a pick would.
        it('opens on the provider the welcome page passed, and says so', () => {
            (mockDialogConfig.data as any).provider = 'minio';

            component.ngOnInit();

            expect(component.activeTemplate.id).toBe('minio');
            expect(component.settingsForm.value.pathStyle).toBe(true);
            expect(component.settingsForm.controls['serviceEndpoint'].hasError('required')).toBe(true);
            expect(analyticsService.trackProviderSelected).toHaveBeenCalledTimes(1);
            expect(analyticsService.trackProviderSelected).toHaveBeenCalledWith('minio', 'welcome');
        });

        it('does not fire provider_selected when opening an existing connection for edit', () => {
            mockDialogConfig.data.connection = { ...mockConnection, serviceEndpoint: 's3.wasabisys.com' };

            component.ngOnInit();

            expect(analyticsService.trackProviderSelected).not.toHaveBeenCalled();
        });

        it('keeps form valid when AWS provider is selected and serviceEndpoint is empty', () => {
            component.ngOnInit();
            component.settingsForm.patchValue({
                connectionName: 'My AWS',
                accessKey: 'AKIA',
                secretKey: 'secret'
            });
            expect(component.settingsForm.valid).toBe(true);
        });

        it('enables Assume Role toggle for AWS provider even without an amazonaws.com endpoint', () => {
            component.ngOnInit();
            expect(component.activeTemplate.id).toBe('aws');
            expect(component.activeTemplate.supportsAssumeRole).toBe(true);
        });
    });

    // The STS endpoint reaches the SDK the same way the service endpoint reaches the S3 client,
    // so anything the service endpoint field rejects has to be rejected here too.
    describe('STS endpoint validation', () => {
        const stsEndpoint = () => component.settingsForm.get('stsEndpoint');

        it('rejects a malformed STS endpoint', () => {
            component.ngOnInit();

            stsEndpoint().setValue('ftp://sts.mycompany.local');

            expect(stsEndpoint().errors).toEqual({ invalidProtocol: true });
        });

        it('keeps rejecting it once assume-role is on', () => {
            component.ngOnInit();
            component.onProviderChange('minio');
            component.settingsForm.get('assumeRole').setValue(true);
            component.onAssumeRoleToggle();

            stsEndpoint().setValue('sts.mycompany.local:99999');

            expect(stsEndpoint().errors).toEqual({ invalidPort: true });
        });
    });

    describe('legacy connection editing', () => {
        it('infers wasabi provider from a legacy connection with wasabisys.com endpoint', () => {
            const legacyConn = {
                connectionId: 'legacy-1',
                connectionName: 'Old Wasabi',
                accessKey: 'k',
                secretKey: 's',
                serviceEndpoint: 'https://s3.wasabisys.com',
                type: ConnectionTypeEnum.local
            };
            (component as any).dynamicDialogConfig.data.connection = legacyConn;
            localConnectionService.testConnection.mockReturnValue(of({ mode: 'unscoped' as const, buckets: [] }));
            component.ngOnInit();
            expect(component.settingsForm.value.provider).toBe('wasabi');
            expect(component.activeTemplate.id).toBe('wasabi');
            expect(component.settingsForm.value.serviceEndpoint).toBe('https://s3.wasabisys.com');
        });

        it('infers r2 provider from a legacy connection with r2.cloudflarestorage.com endpoint', () => {
            const legacyConn = {
                connectionId: 'legacy-r2',
                connectionName: 'Old R2',
                accessKey: 'k',
                secretKey: 's',
                serviceEndpoint: 'https://abc123def456.r2.cloudflarestorage.com',
                type: ConnectionTypeEnum.local
            };
            (component as any).dynamicDialogConfig.data.connection = legacyConn;
            localConnectionService.testConnection.mockReturnValue(of({ mode: 'unscoped' as const, buckets: [] }));
            component.ngOnInit();
            expect(component.settingsForm.value.provider).toBe('r2');
            expect(component.activeTemplate.id).toBe('r2');
        });

        it('infers b2 provider from a legacy connection with backblazeb2.com endpoint', () => {
            const legacyConn = {
                connectionId: 'legacy-b2',
                connectionName: 'Old B2',
                accessKey: 'k',
                secretKey: 's',
                serviceEndpoint: 'https://s3.us-west-001.backblazeb2.com',
                type: ConnectionTypeEnum.local
            };
            (component as any).dynamicDialogConfig.data.connection = legacyConn;
            localConnectionService.testConnection.mockReturnValue(of({ mode: 'unscoped' as const, buckets: [] }));
            component.ngOnInit();
            expect(component.settingsForm.value.provider).toBe('b2');
            expect(component.activeTemplate.id).toBe('b2');
        });

        it('does not toast "correct errors" when reopening an AWS connection with empty serviceEndpoint', () => {
            // Repro: connections saved via the provider-first AWS tile store an empty
            // serviceEndpoint. On reopen, ngOnInit auto-invokes testConnection() before
            // syncEndpointValidators relaxes the initial Validators.required, so the form
            // looks invalid and errorMessage() flashes "Failed, please correct errors".
            const awsConn = {
                connectionId: 'aws-no-endpoint',
                connectionName: 'My AWS',
                accessKey: 'AKIATESTKEY',
                secretKey: 'secret',
                serviceEndpoint: '',
                type: ConnectionTypeEnum.local
            };
            (component as any).dynamicDialogConfig.data.connection = awsConn;
            localConnectionService.testConnection.mockReturnValue(of({ mode: 'unscoped' as const, buckets: [] }));

            component.ngOnInit();

            const errorToasts = vi.mocked(messageService.add).mock.calls.filter(args => args[0]?.severity === 'error');
            expect(errorToasts).toEqual([]);
            expect(component.settingsForm.valid).toBe(true);
        });

        it('strips provider from updateConnection payload', () => {
            const existing = {
                connectionId: 'existing-id',
                connectionName: 'Test',
                accessKey: 'key',
                secretKey: 'secret',
                serviceEndpoint: 's3.example.com',
                type: ConnectionTypeEnum.local
            };
            localConnectionService.updateConnection.mockReturnValue(of([]));
            component.settingsForm.patchValue({ ...existing, provider: 'aws' });

            component.onSubmit();

            const sentPayload = vi.mocked(localConnectionService.updateConnection).mock.lastCall[0];
            expect('provider' in sentPayload).toBe(false);
        });
    });

    it('tells an AWS endpoint by its host suffix, not a substring', () => {
        component.ngOnInit();
        component.onProviderChange('other');
        const ruleFor = (serviceEndpoint: string) => {
            component.settingsForm.patchValue({ serviceEndpoint });
            return component.roleArnRule;
        };
        expect(ruleFor('https://s3.eu-west-1.amazonaws.com')).toBe('aws');
        expect(ruleFor('https://notamazonaws.com')).not.toBe('aws');
        expect(ruleFor('')).not.toBe('aws');
    });

    describe('host-access gating', () => {
        it('does not run the S3 test when access is denied', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(false);
            component.settingsForm.patchValue({
                connectionName: 'c', accessKey: 'a', secretKey: 's', serviceEndpoint: 'https://s3.wasabisys.com',
            });
            const testSpy = vi.spyOn(component['s3ConnectionService'], 'testConnection');
            await component.testConnection();
            expect(hostAccessSpy.ensureFor).toHaveBeenCalled();
            expect(testSpy).not.toHaveBeenCalled();
        });

        it('runs the S3 test when access is granted', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            component.settingsForm.patchValue({
                connectionName: 'c', accessKey: 'a', secretKey: 's', serviceEndpoint: 'https://s3.wasabisys.com',
            });
            const testSpy = vi.spyOn(component['s3ConnectionService'], 'testConnection').mockReturnValue(of({ mode: 'unscoped', buckets: [] } as TestConnectionResult));
            await component.testConnection();
            expect(testSpy).toHaveBeenCalled();
        });

        it('grantAccess() runs the test and clears needsAccess when granted', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            component.needsAccess = true;
            component.settingsForm.patchValue({
                connectionName: 'c', accessKey: 'a', secretKey: 's', serviceEndpoint: 'https://s3.wasabisys.com',
            });
            const testSpy = vi.spyOn(component['s3ConnectionService'], 'testConnection').mockReturnValue(of({ mode: 'unscoped', buckets: [] } as TestConnectionResult));
            await component.grantAccess();
            expect(testSpy).toHaveBeenCalled();
            expect(component.needsAccess).toBe(false);
        });

        it('grantAccess() leaves needsAccess set and runs nothing when denied', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(false);
            component.needsAccess = true;
            const testSpy = vi.spyOn(component['s3ConnectionService'], 'testConnection').mockReturnValue(of({ mode: 'unscoped', buckets: [] } as TestConnectionResult));
            await component.grantAccess();
            expect(testSpy).not.toHaveBeenCalled();
            expect(component.needsAccess).toBe(true);
        });
    });

    describe('endpoint-bucket hint', () => {
        it('offers the split when a virtual-hosted DO URL is typed', () => {
            component.ngOnInit();
            component.settingsForm.patchValue({ provider: 'do_spaces', serviceEndpoint: 'https://mybucket.nyc3.digitaloceanspaces.com' });
            expect(component.bucketOffer.hint).not.toBeNull();
            expect(component.bucketOffer.hint?.extractedBucket).toBe('mybucket');
        });

        it('clears the hint after applyEndpointBucketSplit fires', () => {
            component.ngOnInit();
            component.settingsForm.patchValue({ provider: 'do_spaces', serviceEndpoint: 'https://mybucket.nyc3.digitaloceanspaces.com' });
            const detection = component.bucketOffer.hint!;
            component.applyEndpointBucketSplit(detection, 'hint');
            expect(component.bucketOffer.hint).toBeNull();
            expect(component.settingsForm.value.serviceEndpoint).toBe('https://nyc3.digitaloceanspaces.com');
            expect(component.settingsForm.value.bucketPath).toBe('mybucket');
            expect(analyticsService.trackBucketSplitApplied).toHaveBeenCalledWith('hint', ConnectionTypeEnum.local);
        });

        it('suppresses the hint after dismiss, until the host key changes', () => {
            component.ngOnInit();
            component.settingsForm.patchValue({ provider: 'do_spaces', serviceEndpoint: 'https://mybucket.nyc3.digitaloceanspaces.com' });
            expect(component.bucketOffer.hint).not.toBeNull();
            component.dismissEndpointBucketHint();
            expect(component.bucketOffer.hint).toBeNull();
            component.settingsForm.patchValue({ serviceEndpoint: 'https://mybucket.sfo3.digitaloceanspaces.com' });
            expect(component.bucketOffer.hint).not.toBeNull();
        });

        it('keeps the hint visible when bucketPath is non-empty but a different bucket is detected', () => {
            component.ngOnInit();
            component.settingsForm.patchValue({
                provider: 'do_spaces',
                serviceEndpoint: 'https://mybucket.nyc3.digitaloceanspaces.com',
                bucketPath: 'someotherbucket',
            });
            expect(component.bucketOffer.hint).not.toBeNull();
        });

        it('emits banner-source analytics when applyEndpointBucketSplit is called from banner', () => {
            component.ngOnInit();
            const detection = { correctedEndpoint: 'https://nyc3.digitaloceanspaces.com', extractedBucket: 'mybucket', style: 'virtual' as const };
            component.applyEndpointBucketSplit(detection, 'banner');
            expect(analyticsService.trackBucketSplitApplied).toHaveBeenCalledWith('banner', ConnectionTypeEnum.local);
        });
    });

    describe('endpoint-bucket usage telemetry', () => {
        const DO_BUCKET_URL = 'https://mybucket.nyc3.digitaloceanspaces.com';
        const scopeDetection = {
            correctedEndpoint: 'https://nyc3.digitaloceanspaces.com',
            extractedBucket: 'mybucket',
            style: 'virtual' as const,
        };

        beforeEach(() => {
            component.ngOnInit();
        });

        // The provider tile calls onProviderChange, which sets activeTemplate — the thing the
        // template gates the endpoint field on. Patching the form control alone would leave the
        // AWS template active and the field (and so the hint) unrendered.
        function selectDoSpaces(): void {
            component.onProviderChange('do_spaces');
        }

        it('reports one offer when the hint appears', () => {
            selectDoSpaces();
            component.settingsForm.patchValue({ serviceEndpoint: DO_BUCKET_URL });

            expect(analyticsService.trackBucketSplitSuggested).toHaveBeenCalledTimes(1);
        });

        it('reports nothing when no bucket is detected', () => {
            selectDoSpaces();
            component.settingsForm.patchValue({ serviceEndpoint: 'https://nyc3.digitaloceanspaces.com' });

            expect(analyticsService.trackBucketSplitSuggested).not.toHaveBeenCalled();
        });

        // Typing or editing the bucket portion re-detects on every keypress. The hint stays on
        // screen throughout, so it is one offer — counting detections would report six.
        it('reports one offer while the endpoint is edited character by character', () => {
            selectDoSpaces();
            for (const url of [
                'https://myb.nyc3.digitaloceanspaces.com',
                'https://mybu.nyc3.digitaloceanspaces.com',
                'https://mybuc.nyc3.digitaloceanspaces.com',
                'https://mybuck.nyc3.digitaloceanspaces.com',
                'https://mybucke.nyc3.digitaloceanspaces.com',
                DO_BUCKET_URL,
            ]) {
                component.settingsForm.patchValue({ serviceEndpoint: url });
            }

            expect(analyticsService.trackBucketSplitSuggested).toHaveBeenCalledTimes(1);
        });

        it('reports one offer for an unrelated edit while the hint is showing', () => {
            selectDoSpaces();
            component.settingsForm.patchValue({ serviceEndpoint: DO_BUCKET_URL });
            component.settingsForm.patchValue({ connectionName: 'a' });
            component.settingsForm.patchValue({ accessKey: 'AKIA' });

            expect(analyticsService.trackBucketSplitSuggested).toHaveBeenCalledTimes(1);
        });

        // The banner replaces the hint rather than joining it, so this is still one offer —
        // and bucket_split_applied would fire only once if the user then accepted.
        it('reports one offer when the hint is replaced by the banner after a test', async () => {
            selectDoSpaces();
            component.settingsForm.patchValue({ ...mockConnection, serviceEndpoint: DO_BUCKET_URL });
            expect(analyticsService.trackBucketSplitSuggested).toHaveBeenCalledTimes(1);
            localConnectionService.testConnection.mockReturnValue(of({
                mode: 'unscoped' as const, buckets: [], endpointBucketScope: scopeDetection,
            }));

            await component.testConnection();

            expect(analyticsService.trackBucketSplitSuggested).toHaveBeenCalledTimes(1);
        });

        // AWS hides the Service endpoint field entirely (requiresEndpoint: false), and the hint
        // renders inside it — so a live detection there is an offer the user can never see.
        it('reports nothing when the provider hides the endpoint field', () => {
            // Provider stays AWS, whose template hides the endpoint field.
            component.settingsForm.patchValue({ serviceEndpoint: 'https://mybucket.s3.us-east-1.amazonaws.com' });

            expect(component.bucketOffer.hint).not.toBeNull();
            expect(component.activeTemplate.requiresEndpoint).toBe(false);
            expect(analyticsService.trackBucketSplitSuggested).not.toHaveBeenCalled();
        });

        it('reports a dismissal', () => {
            selectDoSpaces();
            component.settingsForm.patchValue({ serviceEndpoint: DO_BUCKET_URL });
            component.dismissEndpointBucketHint();

            expect(analyticsService.trackBucketSplitDismissed).toHaveBeenCalledTimes(1);
        });

        it('reports no dismissal when there was no hint showing', () => {
            component.dismissEndpointBucketHint();

            expect(analyticsService.trackBucketSplitDismissed).not.toHaveBeenCalled();
        });

        // Re-arming matters: dismissed must never outrun suggested, or the derived
        // `ignored = suggested − applied − dismissed` goes negative.
        it('counts a re-shown offer again so dismissals cannot exceed offers', () => {
            selectDoSpaces();
            component.settingsForm.patchValue({ serviceEndpoint: DO_BUCKET_URL });
            component.dismissEndpointBucketHint();

            component.settingsForm.patchValue({ serviceEndpoint: '' });
            component.settingsForm.patchValue({ serviceEndpoint: DO_BUCKET_URL });
            component.dismissEndpointBucketHint();

            expect(analyticsService.trackBucketSplitSuggested).toHaveBeenCalledTimes(2);
            expect(analyticsService.trackBucketSplitDismissed).toHaveBeenCalledTimes(2);
        });

        it('counts a re-shown offer again so applies cannot exceed offers', () => {
            selectDoSpaces();
            component.settingsForm.patchValue({ serviceEndpoint: DO_BUCKET_URL });
            component.applyEndpointBucketSplit(component.bucketOffer.hint!, 'hint');

            component.settingsForm.patchValue({ serviceEndpoint: DO_BUCKET_URL });
            component.applyEndpointBucketSplit(component.bucketOffer.hint!, 'hint');

            expect(analyticsService.trackBucketSplitSuggested).toHaveBeenCalledTimes(2);
            expect(analyticsService.trackBucketSplitApplied).toHaveBeenCalledTimes(2);
        });
    });

    describe('bucket-scope banner state', () => {
        const detection = {
            correctedEndpoint: 'https://nyc3.digitaloceanspaces.com',
            extractedBucket: 'mybucket',
            style: 'virtual' as const,
        };

        beforeEach(() => {
            component.ngOnInit();
            // testConnection() bails early unless the form is valid.
            component.settingsForm.patchValue(mockConnection);
        });

        it('holds the scope from a successful test result', async () => {
            localConnectionService.testConnection.mockReturnValue(of({
                mode: 'unscoped' as const, buckets: [], endpointBucketScope: detection,
            }));

            await component.testConnection();

            expect(component.bucketOffer.confirmed).toEqual(detection);
        });

        // The banner cannot hang off testResult: a bucket-scoped endpoint usually makes the test
        // FAIL, and the error handler nulls testResult. This is the case the feature exists for.
        it('holds the scope from a failed test, where testResult is nulled', async () => {
            const err: any = new Error('no such bucket');
            err.name = 'NoSuchBucket';
            err.endpointBucketScope = detection;
            localConnectionService.testConnection.mockReturnValue(throwError(() => err));

            await component.testConnection();

            expect(component.testResult).toBeNull();
            expect(component.bucketOffer.confirmed).toEqual(detection);
        });

        it('clears the scope when the form changes', async () => {
            localConnectionService.testConnection.mockReturnValue(of({
                mode: 'unscoped' as const, buckets: [], endpointBucketScope: detection,
            }));
            await component.testConnection();
            expect(component.bucketOffer.confirmed).toEqual(detection);

            component.settingsForm.patchValue({ serviceEndpoint: 'https://nyc3.digitaloceanspaces.com' });

            expect(component.bucketOffer.confirmed).toBeNull();
        });

        it('leaves the scope null when the test reveals nothing', async () => {
            localConnectionService.testConnection.mockReturnValue(of({ mode: 'unscoped' as const, buckets: [] }));

            await component.testConnection();

            expect(component.bucketOffer.confirmed).toBeNull();
        });
    });

    describe('connection issue report', () => {

        // Karma has no fileReplacements (angular.json's test target), so unit tests read
        // environment.ts, where the flag is false. Force it, or this can never be true.
        const withFlagOn = async (body: () => Promise<void>) => {
            const original = environment.features.CONNECTION_ISSUE_REPORT;
            environment.features.CONNECTION_ISSUE_REPORT = 'on';
            try {
                await body();
            }
            finally {
                environment.features.CONNECTION_ISSUE_REPORT = original;
            }
        };

        // Reading the flag through FeaturesService is what lets a ?features= override reach it;
        // environment.ts has it off, so a direct environment read fails this.
        it('follows FeaturesService, not the environment object', async () => {
            vi.spyOn(TestBed.inject(FeaturesService), 'isEnabled').mockReturnValue(true);

            await failTestWith('NoSuchBucket');
            await failTestWith('AccessDenied');

            expect(component.canReport).toBe(true);
        });

        // One failure is usually a typo the user fixes in seconds; a report built from it
        // carries no sequence to reason about.
        it('does not offer the report after a single failure', async () => {
            await withFlagOn(async () => {
                await failTestWith('NoSuchBucket');
                expect(component.canReport).toBe(false);
            });
        });

        it('offers the report once a second, different failure lands', async () => {
            await withFlagOn(async () => {
                await failTestWith('NoSuchBucket');
                await failTestWith('AccessDenied');
                expect(component.canReport).toBe(true);
            });
        });

        // Otherwise clicking Test twice out of frustration unlocks support without
        // anything new being learned.
        it('does not count an identical repeat as a second failure', async () => {
            await withFlagOn(async () => {
                await failTestWith('NoSuchBucket');
                await failTestWith('NoSuchBucket');
                expect(component.canReport).toBe(false);
            });
        });

        // The banner is the only statement of a failure: there is no toast, and the red cross says nothing.
        it('keeps the failure visible after the first one, before any offer', async () => {
            await withFlagOn(async () => {
                await failTestWith('NoSuchBucket');
                expect(component.lastFailure).toBeTruthy();
                expect(component.canReport).toBe(false);
            });
        });

        it('drops the previous failure when a new test starts', async () => {
            await withFlagOn(async () => {
                await failTestWith('NoSuchBucket');
                localConnectionService.testConnection.mockReturnValue(of({ mode: 'unscoped', buckets: [] } as any));
                component.settingsForm.patchValue({ ...mockConnection, bucketPath: '' });
                await component.testConnection();
                expect(component.lastFailure).toBeNull();
            });
        });

        // A required field left empty is the form working, not a problem support can help with.
        it('never counts invalid-form attempts toward the threshold', async () => {
            await withFlagOn(async () => {
                await component.testConnection();
                await component.testConnection();
                await component.testConnection();
                expect(component.canReport).toBe(false);
            });
        });

        it('stays hidden when the flag is off', async () => {
            const original = environment.features.CONNECTION_ISSUE_REPORT;
            environment.features.CONNECTION_ISSUE_REPORT = 'off';
            try {
                await component.testConnection();
                expect(component.canReport).toBe(false);
            }
            finally {
                environment.features.CONNECTION_ISSUE_REPORT = original;
            }
        });

        it('records the failure with the error the SDK produced', async () => {
            const err: any = new Error('no bucket');
            err.name = 'NoSuchBucket';
            localConnectionService.testConnection.mockReturnValue(throwError(() => err));
            component.settingsForm.patchValue(mockConnection);

            await component.testConnection();

            const attempts = recorder.attempts();
            expect(attempts[attempts.length - 1].error.name).toBe('NoSuchBucket');
        });

        // The form stays editable while the request is in flight. Reading it when the
        // error arrives scrubs against the NEW secret — so the OLD one ships verbatim —
        // and describes settings the failed attempt never used.
        it('records the values the attempt used, not edits made while it was in flight', async () => {
            const pending = new Subject<TestConnectionResult>();
            localConnectionService.testConnection.mockReturnValue(pending);
            component.settingsForm.patchValue({
                ...mockConnection, secretKey: 'first-secret-value', region: 'eu-central-1',
            });

            await component.testConnection();
            component.settingsForm.patchValue({ secretKey: 'second-secret-val', region: 'us-east-1' });
            pending.error(new Error('failed with first-secret-value'));

            const attempt = recorder.attempts()[recorder.attempts().length - 1];
            expect(attempt.connection.region).toBe('eu-central-1');
            expect(JSON.stringify(attempt)).not.toContain('first-secret-value');
        });

        it('records the settings the save sent, not the ones typed while it was saving', () => {
            const pending = new Subject<any>();
            localConnectionService.createConnection.mockReturnValue(pending);
            component.settingsForm.patchValue({ ...mockConnection, region: 'eu-central-1' });

            component.onSubmit();
            component.settingsForm.patchValue({ region: 'us-east-1' });
            pending.error(new Error('boom'));

            const attempt = recorder.attempts()[recorder.attempts().length - 1];
            expect(attempt.operation).toBe('create');
            expect(attempt.connection.region).toBe('eu-central-1');
        });

        // The dialog has only redacted snapshots by then, so the scrubber has to come
        // from here, where the raw form still exists.
        it('hands the dialog a note scrubber built from the live form', async () => {
            localConnectionService.testConnection.mockReturnValue(throwError(() => new Error('x')));
            component.settingsForm.patchValue(mockConnection);
            await component.testConnection();
            dialogService.open.mockReturnValue({ onClose: of(undefined) } as any);

            component.openReport();

            const { scrubNote } = vi.mocked(dialogService.open).mock.lastCall[1].data as any;
            expect(scrubNote(`I pasted ${mockConnection.secretKey} here`)).toBe('I pasted [redacted] here');
        });

        // Recording runs before handleError, and it is unconditional — the flag gates only
        // the offer UI. A throw here would cost every user the banner and the field errors.
        it('leaves the error handling intact when recording throws', async () => {
            const err: any = new Error('no bucket');
            err.name = 'NoSuchBucket';
            localConnectionService.testConnection.mockReturnValue(throwError(() => err));
            vi.spyOn(recorder, 'record').mockImplementation(() => {
                throw new Error('recorder exploded');
            });
            component.settingsForm.patchValue(mockConnection);

            await component.testConnection();

            expect(component.lastFailure).toBeTruthy();
            expect(component.testedNegative).toBe(true);
            expect(component.testInProgress).toBe(false);
        });

        it('clears the recorder when the report dialog closes as sent', async () => {
            const err: any = new Error('x');
            err.name = 'NoSuchBucket';
            localConnectionService.testConnection.mockReturnValue(throwError(() => err));
            component.settingsForm.patchValue(mockConnection);
            await component.testConnection();
            dialogService.open.mockReturnValue({ onClose: of({ sent: true }) } as any);

            component.openReport();

            expect(recorder.attempts()).toEqual([]);
        });

        // PrimeNG emits undefined from a header-X or ESC close, so a successful send that
        // ends that way left the sent attempts in the recorder — and reopening re-sent
        // them under a new reportId, which support cannot correlate as a duplicate.
        it('leaves the report dialog no exit that bypasses its own buttons', async () => {
            localConnectionService.testConnection.mockReturnValue(throwError(() => new Error('x')));
            component.settingsForm.patchValue(mockConnection);
            await component.testConnection();
            dialogService.open.mockReturnValue({ onClose: of(undefined) } as any);

            component.openReport();

            const config = vi.mocked(dialogService.open).mock.lastCall[1];
            expect(config.closable).toBe(false);
            expect(config.closeOnEscape).toBe(false);
        });

        // One recorder, so two dialogs would send the same attempts twice.
        it('opens one dialog for a double click, and re-opens after it closes', () => {
            const onClose = new Subject<{
                sent: boolean;
            } | undefined>();
            dialogService.open.mockReturnValue({ onClose } as any);

            component.openReport();
            component.openReport();
            expect(dialogService.open).toHaveBeenCalledTimes(1);

            onClose.next(undefined);
            component.openReport();
            expect(dialogService.open).toHaveBeenCalledTimes(2);
        });
    });

    describe('connection report offer telemetry', () => {

        async function withReportEnabled(run: () => Promise<void>): Promise<void> {
            const original = environment.features.CONNECTION_ISSUE_REPORT;
            environment.features.CONNECTION_ISSUE_REPORT = 'on';
            try {
                await run();
            }
            finally {
                environment.features.CONNECTION_ISSUE_REPORT = original;
            }
        }

        async function failWith(name: string): Promise<void> {
            const err: any = new Error(name);
            err.name = name;
            localConnectionService.testConnection.mockReturnValue(throwError(() => err));
            component.settingsForm.patchValue({ ...mockConnection, bucketPath: '' });
            await component.testConnection();
        }

        it('reports one offer on the rising edge, not once per failure', async () => {
            await withReportEnabled(async () => {
                expect(analyticsService.trackConnectionReportOffered).not.toHaveBeenCalled();

                await failWith('NoSuchBucket');
                await failWith('AccessDenied');
                await failWith('SignatureDoesNotMatch');

                expect(analyticsService.trackConnectionReportOffered).toHaveBeenCalledTimes(1);
            });
        });

        // clear() drops canReport back to false, so the next failure is a fresh rising
        // edge — but the flag guarding it was only ever reset from the sync itself.
        it('reports the offer again after a sent report clears the history', async () => {
            await withReportEnabled(async () => {
                await failWith('NoSuchBucket');
                await failWith('AccessDenied');
                expect(analyticsService.trackConnectionReportOffered).toHaveBeenCalledTimes(1);
                dialogService.open.mockReturnValue({ onClose: of({ sent: true }) } as any);
                component.openReport();
                expect(component.canReport).toBe(false);

                await failWith('NoSuchBucket');
                await failWith('AccessDenied');

                expect(component.canReport).toBe(true);
                expect(analyticsService.trackConnectionReportOffered).toHaveBeenCalledTimes(2);
            });
        });
    });

    describe('unreachable host block', () => {

        // The valueChanges subscription that clears the block is wired in ngOnInit.
        beforeEach(() => { component.ngOnInit(); });

        it('shows the block when the host was unreachable', async () => {
            await failTestWith('HostNameError');
            expect(component.hostUnreachableState?.variant).toBe('endpoint');
        });

        it('shows nothing for a failure that is not a connectivity one', async () => {
            await failTestWith('NoSuchBucket');
            expect(component.hostUnreachableState).toBeNull();
        });

        // Two adjacent blocks saying the same thing is the duplication this design cut elsewhere.
        it('suppresses the plain failure line while the block is showing', async () => {
            await failTestWith('HostNameError');
            expect(component.lastFailure).toBeNull();
        });

        // The form stays editable during a request, so the button must not point at a host the
        // next attempt will not use.
        // The form stays editable during a request, so a late failure must not restore a
        // block offering to open an endpoint the next attempt will not use.
        it('does not restore the block when the failure lands after an edit', async () => {
            const pending = new Subject<any>();
            localConnectionService.testConnection.mockReturnValue(pending.asObservable());
            component.settingsForm.patchValue({ ...mockConnection, bucketPath: '' });
            await component.testConnection();

            component.settingsForm.patchValue({ serviceEndpoint: 'somewhere.else:9000' });
            const err: any = new Error('nope');
            err.name = 'HostNameError';
            pending.error(err);

            expect(component.hostUnreachableState).toBeNull();
        });

        it('clears the block when the endpoint is edited', async () => {
            await failTestWith('HostNameError');
            component.settingsForm.patchValue({ serviceEndpoint: 'other.local:9000' });
            expect(component.hostUnreachableState).toBeNull();
        });

        // handleError's serviceEndpoint field error survives until that control's value changes,
        // and testConnection() early-returns on an invalid form. On AWS the control is never
        // rendered, so nothing can clear it and the dialog is stuck.
        it('leaves the form valid after an unreachable host', async () => {
            await failTestWith('HostNameError');
            expect(component.settingsForm.valid).toBe(true);
        });

        it('re-runs the test when the user retries without editing anything', async () => {
            await failTestWith('HostNameError');
            localConnectionService.testConnection.mockClear();

            await component.testConnection();

            expect(localConnectionService.testConnection).toHaveBeenCalled();
        });
    });

    describe('advanced options on opening a saved connection', () => {
        it('open for a saved role', () => {
            mockDialogConfig.data.connection = { ...mockConnection, roleArn: 'arn:aws:iam::123456789012:role/r' } as any;
            component.ngOnInit();
            expect(component.advancedExpanded).toBe(true);
        });

        it('open for a region the user set', () => {
            mockDialogConfig.data.connection = { ...mockConnection, region: 'eu-cz-1' } as any;
            component.ngOnInit();
            expect(component.advancedExpanded).toBe(true);
        });

        it('stay shut when nothing under them was set', () => {
            mockDialogConfig.data.connection = { ...mockConnection } as any;
            component.ngOnInit();
            expect(component.advancedExpanded).toBe(false);
        });
    });

    describe('advanced options', () => {
        beforeEach(() => { component.ngOnInit(); });

        it('open for a region that is no plain region name, before anything is sent', async () => {
            localConnectionService.testConnection.mockReturnValue(of({ mode: 'unscoped' as const, buckets: [] }));
            component.settingsForm.patchValue({ ...mockConnection, region: 'eu.cz' });

            await component.testConnection();

            expect(localConnectionService.testConnection).not.toHaveBeenCalled();
            expect(component.settingsForm.controls['region'].hasError('InvalidRegion')).toBe(true);
            expect(component.advancedExpanded).toBe(true);
        });

        it('send the region without the spaces around it', async () => {
            localConnectionService.testConnection.mockReturnValue(of({ mode: 'unscoped' as const, buckets: [] }));
            component.settingsForm.patchValue({ ...mockConnection, region: ' eu-cz-1 ' });

            await component.testConnection();

            expect(vi.mocked(localConnectionService.testConnection).mock.lastCall[0].region).toBe('eu-cz-1');
        });

        // Bucket / path lives under them; the fix for keys that cannot list buckets is that field.
        it('open when the test puts its error on Bucket / path', async () => {
            expect(component.advancedExpanded).toBe(false);

            await failTestWith('AccessDenied');

            expect(component.settingsForm.controls['bucketPath'].hasError('ListBucketsDenied')).toBe(true);
            expect(component.advancedExpanded).toBe(true);
        });
    });

    // Self-hosted servers rarely resolve bucket.host, and a saved connection keeps the
    // addressing it was stored with.
    describe('path-style offer', () => {
        beforeEach(() => { component.ngOnInit(); });

        const failVirtualHost = (over: Partial<S3Connection> = {}, provider: 'other' | 'minio' = 'other') => {
            component.onProviderChange(provider);
            component.settingsForm.patchValue({ pathStyle: false });
            return failTestWith('HostNameError', { serviceEndpoint: 'minio.example.com', bucketPath: 'backups', pathStyle: false, ...over });
        };

        it('is offered when an "Other…" connection addressed virtual-host style is unreachable', async () => {
            await failVirtualHost();
            expect(component.hostUnreachableState?.tryPathStyle).toBe(true);
        });

        it('is not offered when path style is already on', async () => {
            await failVirtualHost({ pathStyle: true });
            expect(component.hostUnreachableState?.tryPathStyle).toBeUndefined();
        });

        it('switches to path style and tests again', async () => {
            await failVirtualHost();
            localConnectionService.testConnection.mockClear();
            localConnectionService.testConnection.mockReturnValue(of({ mode: 'scoped', bucket: 'backups' } as any));

            component.tryPathStyle();
            await fixture.whenStable();

            expect(component.settingsForm.value.pathStyle).toBe(true);
            expect(vi.mocked(localConnectionService.testConnection).mock.lastCall[0].pathStyle).toBe(true);
            expect(component.hostUnreachableState).toBeNull();
        });

        // MinIO, because "Other…" renders a p-checkbox this TestBed cannot bind.
        it('wires the block\'s button to the switch', async () => {
            await failVirtualHost({}, 'minio');
            expect(component.hostUnreachableState?.tryPathStyle).toBe(true);
            fixture.detectChanges();
            const block = fixture.debugElement.query(By.css('app-host-unreachable'));
            expect(block).toBeTruthy();
            vi.spyOn(component, 'tryPathStyle').mockImplementation(() => undefined);
            block.triggerEventHandler('tryPathStyle');
            expect(component.tryPathStyle).toHaveBeenCalled();
        });
    });

    it('does not ask whether an AWS key is one when AWS was picked on the welcome page', async () => {
        (mockDialogConfig.data as any).provider = 'aws';
        component.ngOnInit();

        await failTestWith('InvalidAccessKeyId', { serviceEndpoint: '' });

        expect(component.failureHint).toBeNull();
    });

    describe('failure hints', () => {
        beforeEach(() => { component.ngOnInit(); });

        const hintEl = (name: string) => fixture.nativeElement.querySelector(`[data-testid="connection-hint-${name}"]`);

        describe('wrong provider', () => {
            it('asks whether this is an AWS key when AWS was never chosen', async () => {
                await failTestWith('InvalidAccessKeyId', { serviceEndpoint: '' });
                fixture.detectChanges();

                expect(component.failureHint).toBe('wrong-provider');
                expect(hintEl('wrong-provider').querySelector('p-message').getAttribute('text')).toContain('Is this an AWS key?');
            });

            it('covers InvalidClientTokenId too', async () => {
                await failTestWith('InvalidClientTokenId', { serviceEndpoint: '' });
                expect(component.failureHint).toBe('wrong-provider');
            });

            it('stays quiet once the user picked AWS', async () => {
                component.onProviderChange('r2');
                component.onProviderChange('aws');
                await failTestWith('InvalidAccessKeyId', { serviceEndpoint: '' });
                expect(component.failureHint).toBeNull();
            });

            it('stays quiet for another provider', async () => {
                component.onProviderChange('r2');
                await failTestWith('InvalidAccessKeyId', { serviceEndpoint: '0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com' });
                expect(component.failureHint).toBeNull();
            });
        });

        describe('bucket path', () => {
            it('suggests a bucket path when a test without one is denied', async () => {
                await failTestWith('AccessDenied');
                fixture.detectChanges();

                expect(component.failureHint).toBe('bucket-path');
                // Named as the field's label reads, so the user can find it.
                expect(hintEl('bucket-path').textContent).toContain('Bucket / path');
            });

            // The field sits under advanced options, shut by default: the hint has to take the user there.
            it('opens advanced options and focuses Bucket / path from the hint', fakeAsync(() => {
                component.onProviderChange('r2');
                component.failureHint = 'bucket-path';
                fixture.detectChanges();
                expect(fixture.nativeElement.querySelector('[data-testid="advanced-fieldset"]').hidden).toBe(true);

                fixture.nativeElement.querySelector('[data-testid="connection-hint-bucket-path-go"]').click();
                fixture.detectChanges();
                tick();

                const input = fixture.nativeElement.querySelector('#bucketPath');
                expect(component.advancedExpanded).toBe(true);
                expect(input).toBeTruthy();
                expect(document.activeElement).toBe(input);
            }));

            it('stays quiet when a bucket path is set', async () => {
                await failTestWith('AccessDenied', { bucketPath: 'photos' });
                expect(component.failureHint).toBeNull();
            });

            it('stays quiet for the assume-role phase', async () => {
                const err: any = new Error('denied');
                err.name = 'AccessDenied';
                err.phase = 'assume-role';
                localConnectionService.testConnection.mockReturnValue(throwError(() => err));
                component.settingsForm.patchValue({ ...mockConnection, bucketPath: '' });
                await component.testConnection();
                expect(component.failureHint).toBeNull();
            });
        });

        it('clears the hint when the form changes', async () => {
            await failTestWith('AccessDenied');
            component.settingsForm.patchValue({ bucketPath: 'photos' });
            expect(component.failureHint).toBeNull();
        });
    });

    // MinIO and Ceph answer STS themselves, at the service endpoint; MinIO takes no role.
    describe('assume role off AWS', () => {
        const ctl = (name: string) => component.settingsForm.get(name);
        const fillOther = (provider: 'other' | 'minio' | 'ceph', endpoint: string) => {
            component.ngOnInit();
            component.onProviderChange(provider);
            component.settingsForm.patchValue({
                connectionName: 'NAS', accessKey: 'ak', secretKey: 'sk', serviceEndpoint: endpoint, pathStyle: true,
            });
            ctl('assumeRole').setValue(true);
            component.onAssumeRoleToggle();
        };

        it('is available on MinIO and on "Other…" with any endpoint', () => {
            component.ngOnInit();
            component.onProviderChange('minio');
            expect(component.activeTemplate.supportsAssumeRole).toBe(true);
            component.onProviderChange('other');
            component.settingsForm.patchValue({ serviceEndpoint: 'minio.example.com:9000' });
            expect(component.activeTemplate.supportsAssumeRole).toBe(true);
        });

        it('needs neither a role ARN nor an STS endpoint', () => {
            fillOther('minio', 'minio.example.com:9000');

            expect(ctl('roleArn').errors).toBeNull();
            expect(ctl('stsEndpoint').errors).toBeNull();
            expect(component.settingsForm.valid).toBe(true);
        });

        it('still validates an STS endpoint that is typed', () => {
            fillOther('other', 'minio.example.com:9000');
            ctl('stsEndpoint').setValue('ftp://sts.example.com');
            expect(ctl('stsEndpoint').errors).toEqual({ invalidProtocol: true });
        });

        it('requires an AWS-shaped role ARN once "Other…" points at AWS', () => {
            fillOther('other', 'minio.example.com:9000');

            ctl('serviceEndpoint').setValue('s3.eu-west-1.amazonaws.com');

            expect(ctl('assumeRole').value).toBe(true);
            expect(ctl('roleArn').errors).toEqual({ required: true });
            ctl('roleArn').setValue('not-an-arn');
            expect(ctl('roleArn').errors).toEqual({ InvalidRoleArn: true });
            ctl('roleArn').setValue('arn:aws:iam::123456789012:role/backup');
            expect(ctl('roleArn').errors).toBeNull();
        });

        // A built-in `pattern` error has no translation and rendered as "[object Object]".
        it('reports a malformed role ARN under a key the error component can say', () => {
            fillOther('other', 's3.eu-west-1.amazonaws.com');
            ctl('roleArn').setValue('not-an-arn');
            const keys = Object.keys(ctl('roleArn').errors ?? {});
            expect(keys).toEqual(['InvalidRoleArn']);
            expect(errorTranslations['InvalidRoleArn']).toContain('arn:aws:iam::');
        });

        // Off, there is no role to name: nothing is required whatever the endpoint.
        it('asks nothing of the role ARN while assume role is off', () => {
            fillOther('other', 's3.eu-west-1.amazonaws.com');
            ctl('assumeRole').setValue(false);
            component.onAssumeRoleToggle();
            expect(ctl('roleArn').value).toBe('');
            expect(ctl('roleArn').errors).toBeNull();
        });

        // Ceph RGW assumes a role created on it, named by an ARN with no AWS account number.
        it('requires a role ARN on Ceph, in any ARN shape', () => {
            fillOther('ceph', 'rgw.example.internal:7480');
            expect(ctl('roleArn').errors).toEqual({ required: true });
            ctl('roleArn').setValue('arn:aws:iam:::role/backup');
            expect(ctl('roleArn').errors).toBeNull();
        });

        it('does not take a role ARN of spaces on Ceph', () => {
            fillOther('ceph', 'rgw.example.internal:7480');
            ctl('roleArn').setValue('   ');
            expect(ctl('roleArn').errors).toEqual({ required: true });
        });

        it('drops the requirement when the provider moves from Ceph to MinIO', () => {
            fillOther('ceph', 'rgw.example.internal:7480');
            component.onProviderChange('minio');
            expect(ctl('assumeRole').value).toBe(true);
            expect(ctl('roleArn').errors).toBeNull();
        });

        it('relaxes the role ARN again when the endpoint moves off AWS', () => {
            fillOther('other', 's3.eu-west-1.amazonaws.com');
            expect(ctl('roleArn').errors).toEqual({ required: true });

            ctl('serviceEndpoint').setValue('minio.example.com:9000');

            expect(ctl('assumeRole').value).toBe(true);
            expect(ctl('roleArn').errors).toBeNull();
        });
    });

    // Opening a dialog must not rewrite what was saved: a private STS endpoint (a VPC one,
    // say) on an AWS connection would be dropped by the auto-test and by any later save.
    describe('a saved AWS connection with its own STS endpoint', () => {
        const saved = {
            ...mockConnection, connectionId: 'c-sts', serviceEndpoint: '',
            assumeRole: true, roleArn: 'arn:aws:iam::123456789012:role/r',
            stsEndpoint: 'vpce-0abc.sts.us-east-1.vpce.amazonaws.com',
        };

        beforeEach(() => {
            mockDialogConfig.data.connection = saved;
            hostAccessSpy.isGranted.mockResolvedValue(false);
            component.ngOnInit();
        });

        it('keeps the STS endpoint when the dialog opens', () => {
            expect(component.settingsForm.get('stsEndpoint').value).toBe(saved.stsEndpoint);
            expect(component.settingsForm.get('roleArn').errors).toBeNull();
        });

        // Shown on AWS too, so nothing typed there is hidden or silently dropped.
        it('keeps a typed STS endpoint when assume role is switched on', () => {
            component.settingsForm.get('assumeRole').setValue(false);
            component.onAssumeRoleToggle();
            expect(component.settingsForm.get('stsEndpoint').value).toBe('');
            component.settingsForm.get('assumeRole').setValue(true);
            component.onAssumeRoleToggle();
            component.settingsForm.patchValue({ stsEndpoint: 'sts.eu-west-1.amazonaws.com' });
            component.onAssumeRoleToggle();
            expect(component.settingsForm.get('stsEndpoint').value).toBe('sts.eu-west-1.amazonaws.com');
        });

        // An STS host typed for another server must not receive this provider's keys.
        it('clears the STS endpoint when the provider changes', () => {
            component.settingsForm.patchValue({ stsEndpoint: 'https://minio.lan:9000' });
            component.onProviderChange('minio');
            expect(component.settingsForm.get('stsEndpoint').value).toBe('');
        });
    });

    // Opening a saved connection tests it unasked; counted as a click it inflates failures.
    describe('auto test on open', () => {
        it('marks the test run on opening a saved connection as auto, and a click as not', async () => {
            mockDialogConfig.data.connection = { ...mockConnection, connectionId: 'c-1' };
            localConnectionService.testConnection.mockReturnValue(of({ mode: 'unscoped', buckets: [] } as TestConnectionResult));

            component.ngOnInit();
            await fixture.whenStable();

            expect(analyticsService.trackConnectionTestSucceeded).toHaveBeenCalledTimes(1);

            expect(analyticsService.trackConnectionTestSucceeded).toHaveBeenCalledWith(ConnectionTypeEnum.local, 'other', 'edit', expect.objectContaining({ auto: true }));

            await component.testConnection();

            expect(vi.mocked(analyticsService.trackConnectionTestSucceeded).mock.lastCall[3])
                .toEqual(expect.objectContaining({ auto: false }));
        });
    });

    describe('scoped test result', () => {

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
    });
});

// The dialog drawn with its real provider tiles, assume-role section and endpoint hint, and
// driven through clicks and typing, as the e2e tests that used to cover these did.
describe('S3LocalConnectionComponent in the page', () => {
    let fixture: ComponentFixture<S3LocalConnectionComponent>;
    let component: S3LocalConnectionComponent;
    let localConnectionService: MockedObject<S3LocalConnectionService>;
    const dialogConfig = { data: { dialogRef: new DynamicDialogRef(), connection: null as any } };

    beforeEach(() => {
        localConnectionService = spyObj<S3LocalConnectionService>('S3LocalConnectionService', ['createConnection', 'updateConnection', 'testConnection']);
        localConnectionService.testConnection.mockReturnValue(of({ mode: 'unscoped' as const, buckets: [] }));
        localConnectionService.createConnection.mockReturnValue(of({ corsOutcomes: [], connectionId: 'local-1' }));
        dialogConfig.data.connection = null;

        TestBed.configureTestingModule({
            imports: [ReactiveFormsModule, PasswordModule, ToggleSwitchModule, MessageModule, ButtonModule, NoopAnimationsModule],
            declarations: [
                S3LocalConnectionComponent, S3ConnectionFieldsComponent, ConnectionTestHintComponent,
                ProviderTilesComponent, AssumeRoleSectionComponent, EndpointBucketHintComponent,
            ],
            schemas: [NO_ERRORS_SCHEMA],
            providers: dialogProviders({
                local: localConnectionService,
                backend: spyObj<S3BackendConnectionService>('S3BackendConnectionService', ['createConnection']),
                message: spyObj<MessageService>('MessageService', ['add']),
                dialogConfig,
                dialog: spyObj<DialogService>('DialogService', ['open']),
                report: spyObj<ConnectionIssueReportService>('ConnectionIssueReportService', ['build']),
                analytics: spyObj<AnalyticsService>('AnalyticsService', [...DIALOG_EVENTS]),
                hostAccess: grantedHostAccess(),
            }),
        });
    });

    async function open(connection: any = null): Promise<void> {
        dialogConfig.data.connection = connection;
        fixture = TestBed.createComponent(S3LocalConnectionComponent);
        component = fixture.componentInstance;
        vi.spyOn(component, 'closeDialog').mockImplementation(() => undefined);
        await settle();
    }

    async function settle(): Promise<void> {
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
    }

    const q = <T extends HTMLElement = HTMLElement>(selector: string): T | null => fixture.nativeElement.querySelector(selector);
    const shown = (selector: string): boolean => {
        const el = q(selector);
        return !!el && el.offsetParent !== null;
    };

    async function click(selector: string): Promise<void> {
        const el = q(selector);
        expect(el, selector).toBeTruthy();
        el!.click();
        await settle();
    }

    async function type(selector: string, value: string): Promise<void> {
        const el = q<HTMLInputElement>(selector)!;
        el.value = value;
        el.dispatchEvent(new Event('input'));
        await settle();
    }

    async function showAdvanced(): Promise<void> {
        if (!component.advancedExpanded) { await click('[data-testid="advanced-fieldset-toggle"]'); }
    }

    it('starts AWS with assume role off, and switching it on shows the role fields', async () => {
        await open();
        await showAdvanced();

        expect.soft(shown('label[for="assumeRole"]')).toBe(true);
        expect(q<HTMLInputElement>('input#assumeRole')!.checked).toBe(false);
        expect.soft(q('input#roleArn')).toBeNull();
        expect.soft(q('input#externalId')).toBeNull();

        await click('label[for="assumeRole"]');

        expect.soft(shown('input#roleArn')).toBe(true);
        expect.soft(shown('input#externalId')).toBe(true);
        // Optional on AWS too (VPC, regional, FIPS STS); blank means AWS's own STS.
        expect.soft(shown('input#stsEndpoint')).toBe(true);
        expect.soft(q('input#stsEndpoint')?.getAttribute('placeholder')).toMatch(/sts\.amazonaws\.com/);
    });

    // R2 has no assume role: the switch goes off and the role is cleared, which shows on the way back to AWS.
    it('switches assume role off when the provider moves to one without it', async () => {
        await open();
        await showAdvanced();
        await click('label[for="assumeRole"]');
        await type('input#roleArn', 'arn:aws:iam::000000000000:role/e2e-role');
        expect(q<HTMLInputElement>('input#assumeRole')!.checked).toBe(true);

        await click('[data-testid="provider-tile-r2"]');
        expect.soft(q('[data-testid="assume-role-group"]')).toBeNull();
        expect.soft(q('input#assumeRole')).toBeNull();

        await click('[data-testid="provider-tile-aws"]');
        await showAdvanced();
        expect.soft(q<HTMLInputElement>('input#assumeRole')!.checked).toBe(false);
        expect.soft(q('input#roleArn')).toBeNull();
    });

    for (const p of [{ id: 'r2', label: 'R2' }, { id: 'b2', label: 'B2' }]) {
        it(`the ${p.label} tile shows the endpoint and has no assume role`, async () => {
            await open();
            // AWS keeps its endpoint under the advanced options, shut.
            expect(shown('input#serviceEndpoint')).toBe(false);

            await click(`[data-testid="provider-tile-${p.id}"]`);

            expect.soft(q(`[data-testid="provider-tile-${p.id}"]`)?.getAttribute('aria-pressed')).toBe('true');
            expect.soft(shown('input#serviceEndpoint')).toBe(true);
            await showAdvanced();
            expect.soft(q('[data-testid="assume-role-group"]')).toBeNull();
        });
    }

    it('saves the role it was given, and opens a saved role with assume role on', async () => {
        await open();
        await type('input#connectionName', 'assume-role-aws');
        await type('input#accessKey', 'AKIAIOSFODNN7EXAMPLE');
        await type('input#secretKey', 'secret');
        await showAdvanced();
        await click('label[for="assumeRole"]');
        await type('input#roleArn', 'arn:aws:iam::000000000000:role/e2e-role');
        await click('[data-testid="connection-save-button"]');

        expect(localConnectionService.createConnection).toHaveBeenCalledWith(expect.objectContaining({
            assumeRole: true, roleArn: 'arn:aws:iam::000000000000:role/e2e-role',
        }));
        const saved = localConnectionService.createConnection.mock.calls[0][0];

        fixture.destroy();
        await open({ ...saved, connectionId: 'local-1' });

        expect.soft(q('[data-testid="provider-tile-aws"]')?.getAttribute('aria-pressed')).toBe('true');
        expect.soft(component.advancedExpanded).toBe(true);
        expect.soft(q<HTMLInputElement>('input#assumeRole')?.checked).toBe(true);
        expect.soft(q<HTMLInputElement>('input#roleArn')?.value).toBe('arn:aws:iam::000000000000:role/e2e-role');
    });

    it('offers to move a bucket typed into the endpoint, and moves it on apply', async () => {
        await open();
        await click('[data-testid="provider-tile-do_spaces"]');
        await type('input#serviceEndpoint', 'http://mybucket.nyc3.digitaloceanspaces.com');

        expect(q('[data-testid="endpoint-bucket-hint"]')).toBeTruthy();
        expect(q('[data-testid="endpoint-bucket-hint"]')!.textContent).toContain('mybucket');

        await click('[data-testid="endpoint-bucket-hint-apply"]');

        expect.soft(q<HTMLInputElement>('input#serviceEndpoint')!.value).toBe('http://nyc3.digitaloceanspaces.com');
        await showAdvanced();
        expect.soft(q<HTMLInputElement>('#bucketPath')!.value).toBe('mybucket');
        expect.soft(q('[data-testid="endpoint-bucket-hint"]')).toBeNull();
    });

    it('keeps a dismissed hint away until the endpoint host changes', async () => {
        await open();
        await click('[data-testid="provider-tile-do_spaces"]');
        await type('input#serviceEndpoint', 'http://mybucket.nyc3.digitaloceanspaces.com');
        expect(q('[data-testid="endpoint-bucket-hint"]')).toBeTruthy();

        await click('[data-testid="endpoint-bucket-hint-dismiss"]');
        expect.soft(q('[data-testid="endpoint-bucket-hint"]')).toBeNull();

        // Every control's edit re-checks, so the suppression must be keyed on the endpoint, not a bare flag.
        await type('input#connectionName', 'renamed while dismissed');
        expect.soft(q('[data-testid="endpoint-bucket-hint"]')).toBeNull();

        await type('input#serviceEndpoint', 'http://otherbucket.sfo3.digitaloceanspaces.com');
        expect.soft(q('[data-testid="endpoint-bucket-hint"]')?.textContent).toContain('otherbucket');
    });
});
