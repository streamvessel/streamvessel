import {Component, Input, ChangeDetectionStrategy} from '@angular/core';
import {AbstractControl} from "@angular/forms";
import {errorTranslations} from "./error-translations";
@Component({
    selector: 'app-validation-error',
    templateUrl: './validation-error.component.html',
    styleUrls: ['./validation-error.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class ValidationErrorComponent {

    @Input() control: AbstractControl;

    getErrors(): string[] {
        return this.control.errors? Object.keys(this.control.errors) : [];
    }

    getTranslation(key: string): string {
        return errorTranslations[key];
    }

    /**
     * A built-in validator's error value is an object (`pattern`, `min`, `maxlength`…), which
     * rendered as "[object Object]"; only a string value says anything worth showing.
     */
    messageFor(key: string): string {
        const value = this.control.errors?.[key];
        return value?.message || this.getTranslation(key) || (typeof value === 'string' ? value : 'Invalid value');
    }

}
