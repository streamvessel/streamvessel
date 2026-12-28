import { ConnectionAttemptRecorder } from './connection-attempt-recorder';

describe('ConnectionAttemptRecorder', () => {

    let recorder: ConnectionAttemptRecorder;
    const ctx = { mode: 'create' as const, formValid: true, invalidControls: [], hostOrigins: [], hostGranted: true, endpointBucketDetection: null };
    const form = (over: any = {}) => ({ provider: 'aws', serviceEndpoint: 's3.example.com', accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', ...over });

    beforeEach(() => { recorder = new ConnectionAttemptRecorder(); });

    it('records outcomes in order', () => {
        recorder.record({ operation: 'test', outcome: 'invalid-form', form: form(), ctx, durationMs: 1 });
        recorder.record({ operation: 'test', outcome: 'error', form: form(), ctx, durationMs: 2, error: new Error('x') });
        expect(recorder.attempts().map(a => a.outcome)).toEqual(['invalid-form', 'error']);
    });

    it('keeps every attempt — no cap', () => {
        for (let i = 0; i < 40; i++) recorder.record({ operation: 'test', outcome: 'error', form: form(), ctx, durationMs: 1, error: new Error('x') });
        expect(recorder.attempts().length).toBe(40);
    });

    // The form changes between retries, so one shared snapshot would report
    // attempt 1's error against attempt 2's settings.
    it('snapshots the form as it was at each attempt', () => {
        recorder.record({ operation: 'test', outcome: 'error', form: form({ region: 'us-east-1' }), ctx, durationMs: 1, error: new Error('x') });
        recorder.record({ operation: 'test', outcome: 'error', form: form({ region: 'eu-central-1' }), ctx, durationMs: 1, error: new Error('x') });
        expect(recorder.attempts().map(a => a.connection.region)).toEqual(['us-east-1', 'eu-central-1']);
    });

    // Scrubbing at send time with the current form would expose attempt 1.
    it('scrubs each attempt with the values that attempt actually used', () => {
        const first = form({ secretKey: 'first-secret-value' });
        recorder.record({ operation: 'test', outcome: 'error', form: first, ctx, durationMs: 1, error: new Error('failed with first-secret-value') });
        recorder.record({ operation: 'test', outcome: 'error', form: form({ secretKey: 'second-secret-val' }), ctx, durationMs: 1, error: new Error('ok') });

        expect(JSON.stringify(recorder.attempts())).not.toContain('first-secret-value');
    });

    const fail = (over: any = {}, error = new Error('x')) =>
        recorder.record({ operation: 'test', outcome: 'error', form: form(over), ctx, durationMs: 1, error });

    it('counts a lone failure as one', () => {
        fail();
        expect(recorder.distinctFailures()).toBe(1);
    });

    it('does not count an identical repeat', () => {
        fail();
        fail();
        expect(recorder.distinctFailures()).toBe(1);
    });

    it('counts a failure whose error differs', () => {
        const other: any = new Error('nope'); other.name = 'AccessDenied';
        fail();
        fail({}, other);
        expect(recorder.distinctFailures()).toBe(2);
    });

    it('counts a failure whose settings changed', () => {
        fail({ region: 'us-east-1' });
        fail({ region: 'eu-central-1' });
        expect(recorder.distinctFailures()).toBe(2);
    });

    it('ignores invalid-form attempts entirely', () => {
        recorder.record({ operation: 'test', outcome: 'invalid-form', form: form(), ctx, durationMs: 1 });
        recorder.record({ operation: 'test', outcome: 'invalid-form', form: form(), ctx, durationMs: 1 });
        expect(recorder.distinctFailures()).toBe(0);
    });

    it('clears', () => {
        recorder.record({ operation: 'test', outcome: 'error', form: form(), ctx, durationMs: 1, error: new Error('x') });
        recorder.clear();
        expect(recorder.attempts()).toEqual([]);
    });
});
