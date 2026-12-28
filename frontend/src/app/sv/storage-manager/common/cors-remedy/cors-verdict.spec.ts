import { corsVerdict, outcomeFor } from './cors-verdict';

describe('corsVerdict', () => {
    it('reads one bucket\'s outcome', () => {
        const outcomes = [{ bucket: 'a', status: 'FAILED' as const, error: 'no' }, { bucket: 'b', status: 'CONFIGURED' as const, error: null }];
        expect(corsVerdict(outcomeFor(outcomes, 'b'))).toBe('written');
        expect(corsVerdict(outcomeFor(outcomes, 'a'))).toBe('hopeless');
        expect(corsVerdict({ bucket: 'a', status: 'NOT_SUPPORTED', error: null })).toBe('hopeless');
        // A federated connection's provider owns the rule: no write was made, which proves nothing.
        expect(corsVerdict({ bucket: 'a', status: 'PROVIDER_MANAGED', error: null })).toBe('unverified');
        expect(corsVerdict({ bucket: 'a', status: 'SKIPPED', error: null })).toBe('unverified');
        expect(corsVerdict(outcomeFor(null, 'a'))).toBe('unverified');
    });
});
