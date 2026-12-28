import { PartialDeleteError } from './partial-delete-error';

describe('PartialDeleteError', () => {
    it('counts the failures against the whole prefix and names the first one', () => {
        const error = new PartialDeleteError(4000, [
            { key: 'team/locked.pdf', code: 'AccessDenied' },
            { key: 'team/held.doc', code: 'AccessDenied' },
        ]);

        expect(error.message)
            .toBe('2 of 4002 objects could not be deleted (first: team/locked.pdf — AccessDenied)');
        expect(error.name).toBe('PartialDeleteError');
    });
});
