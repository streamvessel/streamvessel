import { corsFixFor, diagnoseRead, ReadEvidence } from './read-diagnosis';

describe('diagnoseRead', () => {
    const base: ReadEvidence = { probe: 'reached', rule: 'NOT_CONFIGURED', httpEndpoint: false, contentEncoding: false };

    it('states CORS only when the probe reached the bucket and it has no rule for the app', () => {
        expect(diagnoseRead(base)).toEqual({ kind: 'cors', sure: true });
    });

    it('says "most likely" on one signal', () => {
        expect(diagnoseRead({ ...base, rule: 'unknown' })).toEqual({ kind: 'cors', sure: false });
        expect(diagnoseRead({ ...base, rule: 'FAILED' })).toEqual({ kind: 'cors', sure: false });
        expect(diagnoseRead({ ...base, probe: 'unknown' })).toEqual({ kind: 'cors', sure: false });
    });

    it('blames the network, not CORS, when a request that skips CORS failed too', () => {
        expect(diagnoseRead({ ...base, probe: 'unreachable' })).toEqual({ kind: 'unreachable' });
    });

    // A federated connection's provider sets the rule, but an unreachable storage or a
    // compressed object still says what it is.
    it('rules CORS out where the provider sets the rule, after the causes it cannot hide', () => {
        expect(diagnoseRead({ ...base, rule: 'PROVIDER_MANAGED' })).toEqual({ kind: 'not-cors', reason: 'provider-managed' });
        expect(diagnoseRead({ ...base, rule: 'PROVIDER_MANAGED', probe: 'unreachable' })).toEqual({ kind: 'unreachable' });
        expect(diagnoseRead({ ...base, rule: 'PROVIDER_MANAGED', contentEncoding: true }))
            .toEqual({ kind: 'not-cors', reason: 'content-encoding' });
    });

    it('rules CORS out when the bucket already has the rule', () => {
        expect(diagnoseRead({ ...base, rule: 'CONFIGURED' })).toEqual({ kind: 'not-cors', reason: 'rule-present' });
    });

    it('rules CORS out at once on a known fact, whatever the probe found', () => {
        const unreachable = { ...base, probe: 'unreachable' as const };
        expect(diagnoseRead({ ...unreachable, httpEndpoint: true })).toEqual({ kind: 'not-cors', reason: 'http' });
        expect(diagnoseRead({ ...unreachable, rule: 'NOT_SUPPORTED' })).toEqual({ kind: 'not-cors', reason: 'not-supported' });
        expect(diagnoseRead({ ...unreachable, contentEncoding: true })).toEqual({ kind: 'not-cors', reason: 'content-encoding' });
    });
});

describe('corsFixFor', () => {
    it('offers the owner the fix, confirms first where they turned CORS off, and sends a recipient to the owner', () => {
        expect(corsFixFor({ owned: true, corsAllowed: true })).toBe('apply');
        expect(corsFixFor(null)).toBe('apply');
        expect(corsFixFor({ owned: true, corsAllowed: false })).toBe('confirm');
        expect(corsFixFor({ owned: false, corsAllowed: false })).toBe('ask-owner');
    });
});
