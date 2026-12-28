import { FormGroup } from '@angular/forms';
import { FieldError } from '../service/dto/FieldError';

/** Codes that advise rather than fault: the connection works without acting on them. */
const ADVISORY_CODES: ReadonlySet<string> = new Set(['ListBucketsDenied']);

/** Marks each named field touched as well, or a field the user never edited shows nothing. */
export function applyFieldErrors(form: FormGroup, errors: FieldError[] | null | undefined): void {
    errors?.forEach(error => {
        const control = form.controls[error.field];
        control?.setErrors({ [error.errorCode]: error.message ? { message: error.message } : true });
        control?.markAsTouched();
    });
}

/** Whether any of the named controls holds an error. */
export function anyInvalid(form: FormGroup, names: readonly string[]): boolean {
    return names.some(name => form.controls[name]?.invalid);
}

/** Run before checking the form, so advice left by the last test never blocks Test or Save. Silent, so it
 *  does not count as an edit that wipes the test result shown. */
export function clearAdvisoryErrors(form: FormGroup): void {
    Object.values(form.controls)
        .filter(control => Object.keys(control.errors ?? {}).some(code => ADVISORY_CODES.has(code)))
        .forEach(control => control.updateValueAndValidity({ emitEvent: false }));
}

/** The provider's verdict on the keys no longer holds once another provider is chosen. */
export function revalidateKeys(form: FormGroup): void {
    ['accessKey', 'secretKey'].forEach(name => form.controls[name]?.updateValueAndValidity({ emitEvent: false }));
}
