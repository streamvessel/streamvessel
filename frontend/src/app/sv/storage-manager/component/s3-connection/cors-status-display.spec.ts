import { corsStatusDisplay, summarizeCorsOutcomes } from './cors-status-display';

describe('corsStatusDisplay', () => {
    // A federated connection's provider sets CORS, which counts as working.
    it('maps PROVIDER_MANAGED to a success tag, never a failure', () => {
        expect(corsStatusDisplay({ name: 'b', corsStatus: 'PROVIDER_MANAGED' }))
            .toEqual(expect.objectContaining({ severity: 'success', label: 'Set by your provider' }));
    });

    it('maps CONFIGURED to a success tag', () => {
        expect(corsStatusDisplay({ name: 'b', corsStatus: 'CONFIGURED' }))
            .toEqual(expect.objectContaining({ severity: 'success', label: 'Configured' }));
    });

    it('maps NOT_SUPPORTED to an info tag', () => {
        expect(corsStatusDisplay({ name: 'b', corsStatus: 'NOT_SUPPORTED' }))
            .toEqual(expect.objectContaining({ severity: 'info', label: 'No CORS support' }));
    });

    it('maps NOT_CONFIGURED to a warning tag', () => {
        expect(corsStatusDisplay({ name: 'b', corsStatus: 'NOT_CONFIGURED' }))
            .toEqual(expect.objectContaining({ severity: 'warn', label: 'Not configured' }));
    });

    it('maps SKIPPED to an info tag', () => {
        expect(corsStatusDisplay({ name: 'b', corsStatus: 'SKIPPED' }))
            .toEqual(expect.objectContaining({ severity: 'info', label: 'Skipped' }));
    });

    it('embeds corsError in the FAILED tooltip', () => {
        const d = corsStatusDisplay({ name: 'b', corsStatus: 'FAILED', corsError: 'AccessDenied' });
        expect(d.severity).toBe('danger');
        expect(d.label).toBe('Failed');
        expect(d.tooltip).toContain('AccessDenied');
    });

    it('falls back to the legacy Valid tag when corsStatus is absent and cors is true', () => {
        expect(corsStatusDisplay({ name: 'b', cors: true }))
            .toEqual(expect.objectContaining({ severity: 'success', label: 'Valid' }));
    });

    it('falls back to the legacy Invalid tag when corsStatus is absent and cors is falsy', () => {
        expect(corsStatusDisplay({ name: 'b' }))
            .toEqual(expect.objectContaining({ severity: 'warn', label: 'Invalid or N/A' }));
    });
});

describe('summarizeCorsOutcomes', () => {
    it('returns no toasts for null, non-array, or empty input', () => {
        expect(summarizeCorsOutcomes(null)).toEqual([]);
        expect(summarizeCorsOutcomes(undefined)).toEqual([]);
        expect(summarizeCorsOutcomes({ bucket: 'x' })).toEqual([]);
        expect(summarizeCorsOutcomes([])).toEqual([]);
    });

    it('builds one success toast with counts when nothing failed', () => {
        const toasts = summarizeCorsOutcomes([
            { bucket: 'a', status: 'CONFIGURED', error: null },
            { bucket: 'b', status: 'CONFIGURED', error: null },
            { bucket: 'c', status: 'NOT_SUPPORTED', error: null },
        ]);
        expect(toasts.length).toBe(1);
        expect(toasts[0].severity).toBe('success');
        expect(toasts[0].summary).toContain('2 bucket(s) configured');
        expect(toasts[0].summary).toContain('1 provider-managed');
    });

    it('builds one sticky error toast listing each FAILED bucket', () => {
        const toasts = summarizeCorsOutcomes([
            { bucket: 'ok', status: 'CONFIGURED', error: null },
            { bucket: 'locked', status: 'FAILED', error: 'AccessDenied' },
            { bucket: 'gone', status: 'FAILED', error: 'UnknownHost' },
        ]);
        expect(toasts.length).toBe(1);
        expect(toasts[0].severity).toBe('error');
        expect(toasts[0].summary).toContain('locked: AccessDenied');
        expect(toasts[0].summary).toContain('gone: UnknownHost');
        expect(toasts[0].summary).toContain('browser uploads may be blocked');
        expect(toasts[0].life).toBe(6000000);
    });

    it('returns no toasts when outcomes contain only SKIPPED or NOT_CONFIGURED', () => {
        expect(summarizeCorsOutcomes([
            { bucket: 'a', status: 'SKIPPED', error: null },
            { bucket: 'b', status: 'NOT_CONFIGURED', error: null },
        ])).toEqual([]);
    });
});

describe('summarizeCorsOutcomes with a provider-managed bucket', () => {
    it('reports it as applied, not failed', () => {
        expect(summarizeCorsOutcomes([{ bucket: 'b', status: 'PROVIDER_MANAGED', error: null }]))
            .toEqual([{ severity: 'success', summary: 'CORS applied — 1 provider-managed.' }]);
    });
});
