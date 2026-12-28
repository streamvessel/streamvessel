import { FormGroup } from '@angular/forms';
import { checkCredentials, CredentialField } from '@stream-vessel/s3-endpoint-kit';
import { adviceText, ShownAdvice } from '../../common/components/validation-error/credential-advice-wording';

export type FieldAdvice = Record<CredentialField, ShownAdvice | null>;

export const NO_ADVICE: FieldAdvice = { accessKey: null, secretKey: null };

/** Advice per key field once the user has typed or a test failed. A field showing an error keeps only a provider suggestion. */
export function fieldAdvice(form: FormGroup, afterFailedTest: boolean): FieldAdvice {
    const { provider, accessKey, secretKey } = form.getRawValue();
    const all = checkCredentials(provider, accessKey, secretKey);
    const shown = (field: CredentialField): ShownAdvice | null => {
        const control = form.get(field);
        const advice = all.find(a => a.field === field);
        if (!advice || !control?.enabled || !(control.dirty || afterFailedTest)
            || (control.invalid && advice.kind !== 'other-provider')) {
            return null;
        }
        return adviceText(advice, provider);
    };
    return { accessKey: shown('accessKey'), secretKey: shown('secretKey') };
}
