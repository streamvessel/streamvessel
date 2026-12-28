import { FormControl, FormGroup } from '@angular/forms';
import { applyFieldErrors, clearAdvisoryErrors } from './field-errors';

describe('field errors from a connection test', () => {
    const form = () => new FormGroup({ bucketPath: new FormControl(''), accessKey: new FormControl('k') });

    it('shows each on its field even when the user never touched it', () => {
        const f = form();

        applyFieldErrors(f, [{ field: 'bucketPath', errorCode: 'ListBucketsDenied' }]);

        expect(f.controls.bucketPath.hasError('ListBucketsDenied')).toBe(true);
        expect(f.controls.bucketPath.touched).toBe(true);
    });

    // Keys that cannot list buckets still make a working connection: the advice must not block Save.
    it('drops advice before the next check, and keeps a real fault', () => {
        const f = form();
        applyFieldErrors(f, [
            { field: 'bucketPath', errorCode: 'ListBucketsDenied' },
            { field: 'accessKey', errorCode: 'InvalidAccessKeyId' },
        ]);

        clearAdvisoryErrors(f);

        expect(f.controls.bucketPath.valid).toBe(true);
        expect(f.controls.accessKey.hasError('InvalidAccessKeyId')).toBe(true);
    });

    // A form's valueChanges resets the test result it shows; dropping advice is not an edit.
    it('drops advice without announcing a change', () => {
        const f = form();
        applyFieldErrors(f, [{ field: 'bucketPath', errorCode: 'ListBucketsDenied' }]);
        const changes = vi.fn();
        f.valueChanges.subscribe(changes);

        clearAdvisoryErrors(f);

        expect(changes).not.toHaveBeenCalled();
    });
});
