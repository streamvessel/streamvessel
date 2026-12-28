import { Component, EventEmitter, inject, Input, Output, ChangeDetectionStrategy } from '@angular/core';
import { ControlContainer, FormGroup, FormGroupDirective } from '@angular/forms';
import { DialogService } from 'primeng/dynamicdialog';
import { take } from 'rxjs';
import { DocViewerComponent } from '../../../common/components/doc-viewer/doc-viewer.component';
import { RoleArnRule } from '../../common/assume-role';
import { assumeRoleOn, ROLE_ARN_COPY } from '../../common/assume-role-form';

/** The Assume Role switch and its fields, on the parent form's controls; the parent handles `toggled`. */
@Component({
    selector: 'app-assume-role-section',
    templateUrl: './assume-role-section.component.html',
    viewProviders: [{ provide: ControlContainer, useExisting: FormGroupDirective }],
    // Its fields sit in the parent's grid as if written there.
    host: { style: 'display: contents' },
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class AssumeRoleSectionComponent {
    @Input({ required: true }) form: FormGroup;
    @Input({ required: true }) rule: RoleArnRule;
    @Output() toggled = new EventEmitter<void>();

    private readonly dialogs = inject(DialogService);

    get on(): boolean {
        return assumeRoleOn(this.form);
    }

    get roleArnRequired(): boolean {
        return this.rule !== 'optional';
    }

    get roleArnCopy(): { placeholder: string; tooltip: string } {
        return ROLE_ARN_COPY[this.rule];
    }

    /** Whether assume role goes to AWS's STS: the AWS provider, or an AWS endpoint under "Other…". */
    get awsTarget(): boolean {
        return this.rule === 'aws';
    }

    openAwsSetupGuide(link: HTMLElement): void {
        this.dialogs.open(DocViewerComponent, {
            header: 'AWS Assume Role Setup Guide',
            modal: true,
            width: 'min(860px, 95vw)',
            data: { docPath: 'assets/docs/aws-assume-role-setup.md' },
        }).onClose.pipe(take(1)).subscribe(() => link.focus());
    }
}
