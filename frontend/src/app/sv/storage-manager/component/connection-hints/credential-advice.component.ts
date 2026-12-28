import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from '@angular/core';
import { ProviderId } from '@stream-vessel/s3-endpoint-kit';
import { ShownAdvice } from '../../../common/components/validation-error/credential-advice-wording';

/** A warning under a key field. It never makes the field invalid. */
@Component({
    selector: 'app-credential-advice',
    template: `
        <small *ngIf="advice" class="block mt-1 text-orange-600" [attr.data-testid]="'credential-advice-' + advice.field">
            {{ advice.text }}
            <button *ngIf="advice.suggestedProvider" type="button" class="p-link text-sm underline ml-1"
                    data-testid="credential-advice-use-provider"
                    (click)="chooseProvider.emit(advice.suggestedProvider)">Use {{ advice.suggestedLabel }}</button>
        </small>
    `,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class CredentialAdviceComponent {
    @Input() advice: ShownAdvice | null = null;
    @Output() chooseProvider = new EventEmitter<ProviderId>();
}
