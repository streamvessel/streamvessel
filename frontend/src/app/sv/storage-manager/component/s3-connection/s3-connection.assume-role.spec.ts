import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { of, throwError } from 'rxjs';
import { MessageService } from 'primeng/api';
import { DialogService, DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { PasswordModule } from 'primeng/password';
import { CheckboxModule } from 'primeng/checkbox';
import { S3ConnectionFieldsComponent } from '../s3-connection-fields/s3-connection-fields.component';
import { S3ConnectionComponent } from './s3-connection.component';
import { AssumeRoleSectionComponent } from '../assume-role-section/assume-role-section.component';
import { ValidationErrorComponent } from '../../../common/components/validation-error/validation-error.component';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { FeaturesService } from '../../../../service/features.service';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { errorTranslations } from '../../../common/components/validation-error/error-translations';
import { spyObj } from '../../../../../testing/spy-obj';

const ROLE_ARN = 'arn:aws:iam::123456789012:role/backup';

const SAVED_ROLE = {
    connectionId: 'conn-1', connectionName: 'c1', accessKey: 'AK', secretKey: '****',
    type: ConnectionTypeEnum.cloud, serviceEndpoint: '',
    assumeRole: true, roleArn: ROLE_ARN, externalId: 'ext-123', stsEndpoint: 'sts.eu-west-1.amazonaws.com',
};

const SAVED_PLAIN = {
    connectionId: 'conn-2', connectionName: 'c2', accessKey: 'AK', secretKey: '****',
    type: ConnectionTypeEnum.cloud, serviceEndpoint: '',
};

describe('S3ConnectionComponent (assume role)', () => {
    let component: S3ConnectionComponent;
    let fixture: ComponentFixture<S3ConnectionComponent>;
    let connSvc: MockedObject<DynamicS3ConnectionService>;

    const build = (connection: any = null) => {
        TestBed.configureTestingModule({
            imports: [ReactiveFormsModule, CheckboxModule, PasswordModule, ToggleSwitchModule],
            declarations: [S3ConnectionComponent, S3ConnectionFieldsComponent, AssumeRoleSectionComponent, ValidationErrorComponent],
            providers: [
                { provide: DynamicS3ConnectionService, useValue: connSvc },
                { provide: MessageService, useValue: { add: () => { } } },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', [
                    'trackProviderSelected', 'trackBucketSplitSuggested', 'trackBucketSplitApplied', 'trackBucketSplitDismissed'
                ]) },
                { provide: DynamicDialogConfig, useValue: { data: { dialogRef: {}, connection } } },
                { provide: DialogService, useValue: spyObj<DialogService>('DialogService', ['open']) },
                { provide: DynamicDialogRef, useValue: { close: () => { } } },
                { provide: FeaturesService, useValue: { isEnabled: () => false } },
            ],
            schemas: [NO_ERRORS_SCHEMA],
        });
        fixture = TestBed.createComponent(S3ConnectionComponent);
        component = fixture.componentInstance;
        vi.spyOn(component, 'closeDialog').mockImplementation(() => undefined);
        fixture.detectChanges();
    };

    const ctl = (name: string) => component.settingsForm.get(name);
    const el = (selector: string): HTMLElement | null => fixture.nativeElement.querySelector(selector);
    const fill = () => component.settingsForm.patchValue({ connectionName: 'c1', accessKey: 'AK', secretKey: 'SK' });
    const switchRole = (on: boolean) => {
        ctl('assumeRole').setValue(on);
        component.onAssumeRoleToggle();
        fixture.detectChanges();
    };
    const created = () => vi.mocked(connSvc.createConnection).mock.lastCall[0] as any;
    const updated = () => vi.mocked(connSvc.updateConnection).mock.lastCall[0] as any;
    const tested = () => vi.mocked(connSvc.testConnection).mock.lastCall[0] as any;
    const failWith = (status: number, fieldErrors: any[], provider?: {
        status: number;
        message: string;
    }) => throwError(() => new HttpErrorResponse({ status, error: { fieldErrors, httpStatus: status, provider } }));

    beforeEach(() => {
        connSvc = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['testConnection', 'createConnection', 'updateConnection', 'setCorsForAllBuckets']);
        connSvc.testConnection.mockReturnValue(of({ mode: 'unscoped', buckets: [] }));
        connSvc.createConnection.mockReturnValue(of({ connectionId: 'new', corsOutcomes: null } as any));
        connSvc.updateConnection.mockReturnValue(of(null));
    });

    describe('the section', () => {
        it('shows the switch alone while off, and the three fields once on', () => {
            build();
            expect(el('[data-testid="assume-role-group"]')).not.toBeNull();
            expect(el('#assumeRole')).not.toBeNull();
            expect(el('#roleArn')).toBeNull();

            switchRole(true);
            expect(el('#roleArn')).not.toBeNull();
            expect(el('#externalId')).not.toBeNull();
            expect(el('#stsEndpoint')).not.toBeNull();

            switchRole(false);
            expect(el('#roleArn')).toBeNull();
        });

        it('is left out for a provider without assume role', () => {
            build();
            component.onProviderChange('r2');
            fixture.detectChanges();
            expect(el('[data-testid="assume-role-group"]')).toBeNull();
        });

        it('marks the required fields, and the secret only while it can be typed', () => {
            const label = (forId: string) => el(`label[htmlFor="${forId}"], label[for="${forId}"]`)?.textContent.trim();
            build();
            expect(label('connectionName')).toBe('Connection name*');
            expect(label('access')).toBe('Access key*');
            expect(label('secretKey')).toBe('Secret key*');
            TestBed.resetTestingModule();
            build(SAVED_PLAIN);
            expect(label('secretKey')).toBe('Secret key');
        });

        it('opens the advanced options on a saved role, with every field shown as stored', () => {
            build(SAVED_ROLE);
            expect(component.advancedExpanded).toBe(true);
            expect((el('#externalId') as HTMLInputElement).value).toBe('ext-123');
            expect((el('#roleArn') as HTMLInputElement).value).toBe(ROLE_ARN);
        });

        it('requires an AWS role ARN on AWS, and none on MinIO', () => {
            build();
            switchRole(true);
            expect(ctl('roleArn').errors).toEqual({ required: true });
            ctl('roleArn').setValue('not-an-arn');
            expect(ctl('roleArn').errors).toEqual({ InvalidRoleArn: true });

            component.onProviderChange('minio');
            expect(ctl('assumeRole').value).toBe(true);
            ctl('roleArn').setValue('');
            expect(ctl('roleArn').errors).toBeNull();
        });

        it('switches itself off on a provider without assume role, and clears the fields', () => {
            build();
            switchRole(true);
            ctl('roleArn').setValue(ROLE_ARN);
            component.onProviderChange('r2');
            expect(ctl('assumeRole').value).toBe(false);
            expect(ctl('roleArn').value).toBe('');
            expect(ctl('roleArn').errors).toBeNull();
        });

        it('follows the endpoint on and off AWS while the switch is on', () => {
            build();
            component.onProviderChange('other');
            ctl('serviceEndpoint').setValue('minio.example.com:9000');
            switchRole(true);
            expect(ctl('roleArn').errors).toBeNull();
            ctl('serviceEndpoint').setValue('s3.eu-west-1.amazonaws.com');
            expect(ctl('roleArn').errors).toEqual({ required: true });
            ctl('serviceEndpoint').setValue('minio.example.com:9000');
            expect(ctl('roleArn').errors).toBeNull();
        });

        it("checks an external ID against STS's own rule", () => {
            build();
            switchRole(true);
            ctl('externalId').setValue('has spaces');
            expect(ctl('externalId').errors).toEqual({ InvalidExternalId: true });
            ctl('externalId').setValue('Acme:prod/backup=1');
            expect(ctl('externalId').errors).toBeNull();
        });
    });

    describe('create', () => {
        it('sends no role field when the role was never touched', () => {
            build();
            fill();
            component.onSubmit();
            const payload = created();
            ['assumeRole', 'roleArn', 'externalId', 'stsEndpoint'].forEach(key => expect(key in payload, key).toBe(false));
        });

        it('sends the role it was given, the external ID as typed', () => {
            build();
            fill();
            switchRole(true);
            component.settingsForm.patchValue({ roleArn: ` ${ROLE_ARN} `, externalId: 'ext-123', stsEndpoint: 'sts.us-west-2.amazonaws.com' });
            component.onSubmit();
            expect(created()).toEqual(expect.objectContaining({
                assumeRole: true, roleArn: ROLE_ARN, externalId: 'ext-123', stsEndpoint: 'sts.us-west-2.amazonaws.com',
            }));
        });
    });

    describe('edit', () => {
        it('leaves out every role field nobody changed', () => {
            build(SAVED_ROLE);
            component.settingsForm.patchValue({ connectionName: 'renamed' });
            component.onSubmit();
            const payload = updated();
            expect(payload.connectionName).toBe('renamed');
            ['assumeRole', 'roleArn', 'externalId', 'stsEndpoint'].forEach(key => expect(key in payload, key).toBe(false));
        });

        it('sends a changed field alone, and a cleared one as an empty string', () => {
            build(SAVED_ROLE);
            component.settingsForm.patchValue({ externalId: 'ext-456', stsEndpoint: '' });
            component.onSubmit();
            const payload = updated();
            expect(payload.externalId).toBe('ext-456');
            expect(payload.stsEndpoint).toBe('');
            expect('roleArn' in payload).toBe(false);
            expect('assumeRole' in payload).toBe(false);
        });

        it('clears every role field when the switch goes off', () => {
            build(SAVED_ROLE);
            switchRole(false);
            component.onSubmit();
            expect(updated()).toEqual(expect.objectContaining({
                assumeRole: false, roleArn: '', externalId: '', stsEndpoint: '',
            }));
        });

        it('sends nothing new for a connection without a role', () => {
            build(SAVED_PLAIN);
            component.onSubmit();
            const payload = updated();
            ['assumeRole', 'roleArn', 'externalId', 'stsEndpoint'].forEach(key => expect(key in payload, key).toBe(false));
            expect('assumeRole' in tested()).toBe(false);
        });

        // Apply CORS saves without closing: what it saved is the new baseline for the next save.
        it('sends a field changed back after a save that kept the dialog open', () => {
            build(SAVED_ROLE);
            connSvc.setCorsForAllBuckets.mockReturnValue(of([]));
            ctl('externalId').setValue('ext-456');
            component.settingsForm.markAsDirty();
            component.applyCORSRules();
            expect(updated().externalId).toBe('ext-456');

            ctl('externalId').setValue('ext-123');
            component.onSubmit();
            expect(updated().externalId).toBe('ext-123');
        });

        it('leaves the form pristine after Apply CORS saves a role field', () => {
            build(SAVED_ROLE);
            connSvc.setCorsForAllBuckets.mockReturnValue(of([]));
            ctl('externalId').setValue('ext-456');
            component.settingsForm.markAsDirty();
            component.applyCORSRules();
            expect(component.settingsForm.dirty).toBe(false);
            expect(component.applyCorsLabel).toBe('Apply CORS');
        });

        it('tests a role switched off with the cleared fields, not the stored role', () => {
            build(SAVED_ROLE);
            switchRole(false);
            component.testConnection();
            expect(tested()).toEqual(expect.objectContaining({
                assumeRole: false, roleArn: '', externalId: '', stsEndpoint: '',
            }));
        });

        it('words an STS refusal from Apply CORS on Ceph by the cluster, never with the AWS ARN example', () => {
            build({ ...SAVED_ROLE, serviceEndpoint: 'rgw.example.internal:7480', roleArn: 'arn:aws:iam:::role/backup', stsEndpoint: '' });
            component.onProviderChange('ceph');
            component.settingsForm.patchValue({ serviceEndpoint: 'rgw.example.internal:7480', roleArn: 'arn:aws:iam:::role/backup' });
            component.settingsForm.markAsPristine();
            connSvc.setCorsForAllBuckets.mockReturnValue(failWith(422, [{ field: 'roleArn', errorCode: 'InvalidRoleArn' }]));
            component.applyCORSRules();
            expect(ctl('roleArn').errors).toEqual({ RoleArnRejected: true });
        });

        it('says a MinIO refusal outside the test in words, marking no field', () => {
            build({ ...SAVED_ROLE, serviceEndpoint: 'minio.example.com:9000', roleArn: '', stsEndpoint: '' });
            const add = vi.spyOn(TestBed.inject(MessageService), 'add').mockImplementation(() => undefined);
            connSvc.setCorsForAllBuckets.mockReturnValue(failWith(403, [{ field: 'roleArn', errorCode: 'AssumeRoleDenied' }]));
            component.applyCORSRules();
            expect(ctl('roleArn').errors).toBeNull();
            // In the Apply CORS toast itself, not a second one.
            expect(add).toHaveBeenCalledTimes(1);
            expect(vi.mocked(add).mock.lastCall[0].summary).toContain('temporary credentials');
        });

        it('words the refusal itself in the save toast, wherever it sits among the field errors', () => {
            build({ ...SAVED_ROLE, serviceEndpoint: 'minio.example.com:9000', roleArn: '', stsEndpoint: '' });
            const add = vi.spyOn(TestBed.inject(MessageService), 'add').mockImplementation(() => undefined);
            component.settingsForm.patchValue({ connectionName: 'renamed' });
            connSvc.updateConnection.mockReturnValue(failWith(400, [
                { field: 'connectionName', errorCode: 'required' },
                { field: 'roleArn', errorCode: 'AssumeRoleDenied' },
            ]));
            component.onSubmit();
            expect(add).toHaveBeenCalledTimes(1);
            expect(vi.mocked(add).mock.lastCall[0].summary).toContain('temporary credentials');
        });

        it('puts an STS refusal from Apply CORS on its field', () => {
            build(SAVED_ROLE);
            connSvc.setCorsForAllBuckets.mockReturnValue(failWith(403, [{ field: 'roleArn', errorCode: 'AssumeRoleDenied' }]));
            component.applyCORSRules();
            expect(Object.keys(ctl('roleArn').errors)).toEqual(['AssumeRoleDenied']);
        });

        // The test assumes the role the form shows, whatever the server does with a field left out.
        it('tests a saved role with every field as shown', () => {
            build(SAVED_ROLE);
            expect(tested()).toEqual(expect.objectContaining({
                assumeRole: true, roleArn: ROLE_ARN, externalId: 'ext-123', stsEndpoint: 'sts.eu-west-1.amazonaws.com',
            }));
        });
    });

    describe('errors', () => {
        beforeEach(() => {
            build();
            fill();
            switchRole(true);
            ctl('roleArn').setValue(ROLE_ARN);
        });

        it('puts RoleArnRequired on the role ARN at save, in words', () => {
            component.advancedExpanded = false;
            connSvc.createConnection.mockReturnValue(failWith(400, [{ field: 'roleArn', errorCode: 'RoleArnRequired' }]));
            component.onSubmit();
            expect(ctl('roleArn').errors).toEqual({ RoleArnRequired: true });
            expect(errorTranslations.RoleArnRequired).toBeTruthy();
            expect(component.advancedExpanded).toBe(true);
        });

        it('puts InvalidStsEndpoint on the STS endpoint at save, in words', () => {
            connSvc.createConnection.mockReturnValue(failWith(400, [{ field: 'stsEndpoint', errorCode: 'InvalidStsEndpoint' }]));
            component.onSubmit();
            expect(ctl('stsEndpoint').errors).toEqual({ InvalidStsEndpoint: true });
            expect(errorTranslations.InvalidStsEndpoint).toBeTruthy();
        });

        for (const code of ['AssumeRoleDenied', 'InvalidRoleArn']) {
            it(`puts the test's ${code} on the role ARN`, () => {
                connSvc.testConnection.mockReturnValue(failWith(422, [{ field: 'roleArn', errorCode: code }]));
                component.testConnection();
                expect(Object.keys(ctl('roleArn').errors)).toEqual([code]);
                expect(component.lastFailure).toBe('check the role ARN');
            });
        }

        it('words InvalidRoleArn on AWS without asking for the full ARN', () => {
            connSvc.testConnection.mockReturnValue(failWith(422, [{ field: 'roleArn', errorCode: 'InvalidRoleArn' }]));
            component.testConnection();
            expect(ctl('roleArn').errors['InvalidRoleArn'].message).toBe(errorTranslations.RoleArnRejected);
        });

        it('lets the user test again after a role refusal without editing the Role ARN', () => {
            connSvc.testConnection.mockReturnValue(failWith(422, [{ field: 'roleArn', errorCode: 'AssumeRoleDenied' }]));
            component.testConnection();
            ctl('externalId').setValue('Acme-7f3a');
            connSvc.testConnection.mockReturnValue(of({ mode: 'unscoped', buckets: [] }));
            component.testConnection();
            expect(connSvc.testConnection).toHaveBeenCalledTimes(2);
            expect(component.testedPositive).toBe(true);
            expect(ctl('roleArn').errors).toBeNull();
        });

        it('lets the user test again after the STS endpoint did not answer', () => {
            ctl('stsEndpoint').setValue('sts.example.com');
            connSvc.testConnection.mockReturnValue(failWith(422, [{ field: 'stsEndpoint', errorCode: 'StorageUnreachable' }]));
            component.testConnection();
            connSvc.testConnection.mockReturnValue(of({ mode: 'unscoped', buckets: [] }));
            component.testConnection();
            expect(connSvc.testConnection).toHaveBeenCalledTimes(2);
        });

        it('lets the user test again after STS rejected the keys, while assume role is on', () => {
            connSvc.testConnection.mockReturnValue(failWith(422, [{ field: 'accessKey', errorCode: 'InvalidAccessKeyId' }]));
            component.testConnection();
            ctl('stsEndpoint').setValue('sts.eu-west-1.amazonaws.com');
            connSvc.testConnection.mockReturnValue(of({ mode: 'unscoped', buckets: [] }));
            component.testConnection();
            expect(connSvc.testConnection).toHaveBeenCalledTimes(2);
        });

        it('keeps a rejected access key blocking the retry without a role, as before', () => {
            switchRole(false);
            connSvc.testConnection.mockReturnValue(failWith(422, [{ field: 'accessKey', errorCode: 'InvalidAccessKeyId' }]));
            component.testConnection();
            component.testConnection();
            expect(connSvc.testConnection).toHaveBeenCalledTimes(1);
        });

        it('still refuses a malformed Role ARN on the next test', () => {
            connSvc.testConnection.mockReturnValue(failWith(422, [{ field: 'roleArn', errorCode: 'AssumeRoleDenied' }]));
            ctl('roleArn').setValue('not-an-arn');
            component.testConnection();
            expect(connSvc.testConnection).not.toHaveBeenCalled();
            expect(ctl('roleArn').errors).toEqual({ InvalidRoleArn: true });
        });

        it("quotes STS's own message for a refused role in the banner", () => {
            const said = 'User: arn:aws:iam::123456789012:user/ci is not authorized to perform: sts:AssumeRole.';
            connSvc.testConnection.mockReturnValue(failWith(422, [{ field: 'roleArn', errorCode: 'AssumeRoleDenied' }], { status: 403, message: said }));
            component.testConnection();
            expect(ctl('roleArn').errors).toEqual({ AssumeRoleDenied: true });
            expect(component.lastFailure).toBe(`${errorTranslations.AssumeRoleDenied}. STS said: “${said}” (HTTP 403).`);
        });

        it("adds no STS words where STS's message is about another field", () => {
            connSvc.testConnection.mockReturnValue(failWith(422, [{ field: 'accessKey', errorCode: 'InvalidAccessKeyId' }], { status: 403, message: 'The security token included in the request is invalid' }));
            component.testConnection();
            expect(component.lastFailure).not.toContain('STS said');
        });

        it('blames no role field on MinIO, where the ARN may be blank by design', () => {
            component.onProviderChange('minio');
            component.settingsForm.patchValue({ serviceEndpoint: 'minio.example.com:9000', roleArn: '' });
            connSvc.testConnection.mockReturnValue(failWith(422, [{ field: 'roleArn', errorCode: 'AssumeRoleDenied' }]));
            component.testConnection();
            expect(ctl('roleArn').errors).toBeNull();
            expect(component.lastFailure).toContain('refused to issue temporary credentials');
        });

        it("words a Ceph refusal by the cluster's policy, and never with AWS's ARN example", () => {
            component.onProviderChange('ceph');
            component.settingsForm.patchValue({ serviceEndpoint: 'rgw.example.internal:7480', roleArn: 'arn:aws:iam:::role/backup' });
            connSvc.testConnection.mockReturnValue(failWith(422, [{ field: 'roleArn', errorCode: 'AssumeRoleDenied' }]));
            component.testConnection();
            expect(ctl('roleArn').errors['AssumeRoleDenied'].message).toContain('policy on the cluster');

            ctl('roleArn').setValue('arn:aws:iam:::role/restore');
            connSvc.testConnection.mockReturnValue(failWith(422, [{ field: 'roleArn', errorCode: 'InvalidRoleArn' }]));
            component.testConnection();
            expect(ctl('roleArn').errors).toEqual({ RoleArnRejected: true });
        });

        it("puts the test's InvalidAccessKeyId on the access key", () => {
            connSvc.testConnection.mockReturnValue(failWith(422, [{ field: 'accessKey', errorCode: 'InvalidAccessKeyId' }]));
            component.testConnection();
            expect(ctl('accessKey').errors).toEqual({ InvalidAccessKeyId: true });
        });

        // The no-answer codes' usual words name the service endpoint.
        it('names the STS endpoint when it never answered the test', () => {
            connSvc.testConnection.mockReturnValue(failWith(422, [{ field: 'stsEndpoint', errorCode: 'UnknownHost' }]));
            component.testConnection();
            const error = ctl('stsEndpoint').errors['UnknownHost'];
            expect(error.message).toContain('STS endpoint');
            expect(component.lastFailure).toContain('STS endpoint');
            expect(ctl('serviceEndpoint').errors).toBeNull();
        });

        it('names the STS endpoint when it never answered outside the test', () => {
            connSvc.createConnection.mockReturnValue(failWith(502, [{ field: 'stsEndpoint', errorCode: 'StorageUnreachable' }]));
            component.onSubmit();
            expect(ctl('stsEndpoint').errors['StorageUnreachable'].message).toContain('STS endpoint');
        });

        it('keeps the usual words for an STS that is the storage endpoint', () => {
            connSvc.testConnection.mockReturnValue(failWith(422, [{ field: 'serviceEndpoint', errorCode: 'UnknownHost' }]));
            component.testConnection();
            expect(ctl('serviceEndpoint').errors).toEqual({ UnknownHost: true });
        });

        it('places no role error once the role is switched off', () => {
            switchRole(false);
            connSvc.createConnection.mockReturnValue(failWith(400, [{ field: 'roleArn', errorCode: 'RoleArnRequired' }]));
            component.onSubmit();
            expect(ctl('roleArn').errors).toBeNull();
        });
    });
});
