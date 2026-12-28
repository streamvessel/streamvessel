import { Component, ChangeDetectionStrategy } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormBuilder, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { InputTextModule } from 'primeng/inputtext';
import { TooltipModule } from 'primeng/tooltip';
import { DialogService, DynamicDialogRef } from 'primeng/dynamicdialog';
import { Subject } from 'rxjs';
import type { MockedObject } from 'vitest';
import { spyObj } from '../../../../../testing/spy-obj';
import { DocViewerComponent } from '../../../common/components/doc-viewer/doc-viewer.component';
import { ValidationErrorComponent } from '../../../common/components/validation-error/validation-error.component';
import { RoleArnRule } from '../../common/assume-role';
import { AssumeRoleSectionComponent } from './assume-role-section.component';

/** A form shaped like the two connection forms, with the section where they put it. */
@Component({
    template: `
        <form [formGroup]="form" (ngSubmit)="submits = submits + 1">
            <div class="grid formgrid p-fluid">
                <app-assume-role-section [form]="form" [rule]="rule" (toggled)="toggles = toggles + 1"></app-assume-role-section>
            </div>
        </form>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class HostComponent {
    form: FormGroup;
    rule: RoleArnRule = 'aws';
    toggles = 0;
    submits = 0;

    constructor(formBuilder: FormBuilder) {
        this.form = formBuilder.group({ assumeRole: [false], roleArn: [''], externalId: [''], stsEndpoint: [''] });
    }
}

describe('AssumeRoleSectionComponent', () => {
    let fixture: ComponentFixture<HostComponent>;
    let host: HostComponent;
    let dialogs: MockedObject<DialogService>;
    let guideClosed: Subject<void>;

    const el = (selector: string): HTMLElement | null => fixture.nativeElement.querySelector(selector);
    const label = (forId: string) => el(`label[for="${forId}"]`)?.textContent.replace(/\s+/g, ' ').trim();
    const turnOn = () => {
        host.form.get('assumeRole').setValue(true);
        fixture.detectChanges();
    };
    const withRule = (rule: RoleArnRule) => {
        host.rule = rule;
        turnOn();
    };

    const guideLink = () => el('[data-testid="aws-setup-guide"]') as HTMLButtonElement | null;

    beforeEach(() => {
        dialogs = spyObj<DialogService>('DialogService', ['open']);
        guideClosed = new Subject<void>();
        dialogs.open.mockReturnValue({ onClose: guideClosed } as unknown as DynamicDialogRef);
        TestBed.configureTestingModule({
            imports: [ReactiveFormsModule, ToggleSwitchModule, InputTextModule, TooltipModule],
            declarations: [HostComponent, AssumeRoleSectionComponent, ValidationErrorComponent],
            providers: [{ provide: DialogService, useValue: dialogs }],
        });
        fixture = TestBed.createComponent(HostComponent);
        host = fixture.componentInstance;
        fixture.detectChanges();
    });

    it('is the switch alone while off', () => {
        expect(el('[data-testid="assume-role-group"]')).not.toBeNull();
        expect(el('#assumeRole')).not.toBeNull();
        expect(el('#roleArn')).toBeNull();
        expect(el('#externalId')).toBeNull();
        expect(el('#stsEndpoint')).toBeNull();
    });

    it("binds the parent form's own controls", () => {
        turnOn();
        const roleArn = el('#roleArn') as HTMLInputElement;
        roleArn.value = 'arn:aws:iam::123456789012:role/r';
        roleArn.dispatchEvent(new Event('input'));
        expect(host.form.value.roleArn).toBe('arn:aws:iam::123456789012:role/r');

        host.form.patchValue({ externalId: 'Acme-7f3a' });
        fixture.detectChanges();
        expect((el('#externalId') as HTMLInputElement).value).toBe('Acme-7f3a');
    });

    it('reports a click on the switch to the parent, after the control has moved', () => {
        const input = el('#assumeRole input') as HTMLInputElement ?? el('.p-toggleswitch') as HTMLElement;
        input.click();
        fixture.detectChanges();
        expect(host.toggles).toBe(1);
        expect(host.form.value.assumeRole).toBe(true);
        expect(el('#roleArn')).not.toBeNull();
    });

    it('asks for an AWS role ARN on AWS, and defaults STS to AWS', () => {
        withRule('aws');
        expect(label('roleArn')).toBe('Role ARN*');
        expect(el('#stsEndpoint').getAttribute('placeholder')).toBe('Default: sts.amazonaws.com');
    });

    it("asks for Ceph's role ARN in its own shape, with STS at the service endpoint", () => {
        withRule('required');
        expect(label('roleArn')).toBe('Role ARN*');
        expect(el('#roleArn').getAttribute('placeholder')).toBe('e.g. arn:aws:iam:::role/backup');
        expect(el('#stsEndpoint').getAttribute('placeholder')).toBe('Same as the service endpoint');
    });

    it('marks the role ARN optional where none is needed (MinIO)', () => {
        withRule('optional');
        expect(label('roleArn')).toBe('Role ARN (optional)');
        expect(el('#stsEndpoint').getAttribute('placeholder')).toBe('Same as the service endpoint');
    });

    it('marks the external ID and the STS endpoint optional on every rule', () => {
        turnOn();
        expect(label('externalId')).toBe('External ID (optional)');
        expect(label('stsEndpoint')).toBe('STS endpoint (optional)');
    });

    it("shows each field's errors under it, the parent's validators and the server's alike", () => {
        turnOn();
        host.form.get('roleArn').setErrors({ InvalidRoleArn: true });
        host.form.get('roleArn').markAsTouched();
        host.form.get('stsEndpoint').setErrors({ InvalidStsEndpoint: true });
        host.form.get('stsEndpoint').markAsTouched();
        host.form.get('externalId').setErrors({ InvalidExternalId: true });
        host.form.get('externalId').markAsTouched();
        fixture.detectChanges();
        const text = fixture.nativeElement.textContent;
        expect(text).toContain("Use the role's full ARN");
        expect(text).toContain('This STS endpoint is not allowed');
        expect(text).toContain('Use 2 to 1224 letters');
    });

    it('offers the AWS setup guide on AWS, with the switch off or on', () => {
        expect(guideLink()?.textContent.trim()).toBe('AWS setup guide');
        turnOn();
        expect(guideLink()).not.toBeNull();
    });

    it.each<RoleArnRule>(['required', 'optional'])('leaves the AWS guide out off AWS (role ARN %s)', rule => {
        withRule(rule);
        expect(guideLink()).toBeNull();
    });

    it('opens the guide without submitting the form or moving the switch', () => {
        guideLink().click();
        fixture.detectChanges();
        expect(dialogs.open).toHaveBeenCalledExactlyOnceWith(DocViewerComponent, expect.objectContaining({
            header: 'AWS Assume Role Setup Guide',
            data: { docPath: 'assets/docs/aws-assume-role-setup.md' },
        }));
        expect(host.submits).toBe(0);
        expect(host.form.value.assumeRole).toBe(false);
    });

    it('puts the focus back on the link once the guide closes', () => {
        guideLink().click();
        expect(document.activeElement).not.toBe(guideLink());
        guideClosed.next();
        expect(document.activeElement).toBe(guideLink());
    });

    it('takes no box of its own in the parent grid', () => {
        expect(getComputedStyle(el('app-assume-role-section')).display).toBe('contents');
    });
});
