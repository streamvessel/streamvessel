import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { ControlContainer, FormGroupDirective } from '@angular/forms';
import { S3ConnectionForm } from './s3-connection-form';

/**
 * The fields the account and the device S3 connection forms share, on the parent form's controls.
 * What only one form has is projected: `[endpointExtra]` under the endpoint, `[secretKeyExtra]`
 * under the secret key, anything else before the advanced options.
 */
@Component({
    selector: 'app-s3-connection-fields',
    templateUrl: './s3-connection-fields.component.html',
    styleUrls: ['./s3-connection-fields.component.scss'],
    viewProviders: [{ provide: ControlContainer, useExisting: FormGroupDirective }],
    host: { style: 'display: contents' },
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class S3ConnectionFieldsComponent {
    @Input({ required: true }) form: S3ConnectionForm;
    @Input() endpointMargin = 'mb-2';
}
