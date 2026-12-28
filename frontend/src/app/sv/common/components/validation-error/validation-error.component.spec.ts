import { FormControl } from '@angular/forms';
import { ValidationErrorComponent } from './validation-error.component';

describe('ValidationErrorComponent', () => {
    const messageFor = (errors: Record<string, unknown>, key: string) => {
        const component = new ValidationErrorComponent();
        component.control = new FormControl('x');
        component.control.setErrors(errors);
        return component.messageFor(key);
    };

    it('translates a known key', () => {
        expect(messageFor({ required: true }, 'required')).toBe('This field is required.');
    });

    it('shows an untranslated string value as it is', () => {
        expect(messageFor({ ServerSaid: 'Bucket is locked' }, 'ServerSaid')).toBe('Bucket is locked');
    });

    it("prefers a message set with the error over the code's own wording", () => {
        const named = 'No bucket named “photos” on this account. Check the spelling.';
        expect(messageFor({ NoSuchBucket: { message: named } }, 'NoSuchBucket')).toBe(named);
    });

    // `pattern`, `min` and the like carry objects, which used to render as "[object Object]".
    it('never prints an untranslated object value', () => {
        expect(messageFor({ pattern: { requiredPattern: '^a$', actualValue: 'x' } }, 'pattern')).toBe('Invalid value');
        expect(messageFor({ SomeFlag: true }, 'SomeFlag')).toBe('Invalid value');
    });
});
