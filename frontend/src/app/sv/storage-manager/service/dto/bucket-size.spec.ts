import { addChunk, BucketSize, isInvalidTokenRefusal, seedFrom } from './bucket-size';

const AT = '2026-09-27T10:00:00.000Z';
const EARLIER = '2026-09-20T09:00:00.000Z';

function stored(over: Partial<BucketSize> = {}): BucketSize {
    return {
        bucket: 'b', bytes: 100, objects: 4, source: 'walk', resumeToken: 't1',
        partial: true, passes: 2, startedAt: EARLIER, measuredAt: EARLIER, ...over,
    };
}

describe('seedFrom', () => {
    it('starts fresh when there is nothing stored', () => {
        expect(seedFrom(undefined)).toBeUndefined();
    });

    it('starts fresh when the stored reading is complete', () => {
        expect(seedFrom(stored({ resumeToken: undefined, partial: false }))).toBeUndefined();
    });

    it('carries the totals and counts one more pass when the stored reading is partial', () => {
        const seeded = seedFrom(stored());
        expect(seeded.bytes).toBe(100);
        expect(seeded.objects).toBe(4);
        expect(seeded.passes).toBe(3);
        expect(seeded.startedAt).toBe(EARLIER);
    });
});

describe('addChunk', () => {
    it('starts a first pass from nothing', () => {
        const next = addChunk(undefined, { bucket: 'b', bytes: 10, objects: 2, nextToken: 't' }, AT);
        // `prefix: undefined` is not noise: Jasmine's `toEqual` compares own-key counts and
        // counts a key whose value is undefined, and `addChunk` always writes the key.
        expect(next).toEqual({
            bucket: 'b', bytes: 10, objects: 2, source: 'walk', resumeToken: 't',
            partial: true, passes: 1, startedAt: AT, measuredAt: AT, prefix: undefined,
        });
    });

    it('adds to a seeded accumulator and keeps its pass count and start', () => {
        const next = addChunk(seedFrom(stored()), { bucket: 'b', bytes: 25, objects: 1, nextToken: 't2' }, AT);
        expect(next.bytes).toBe(125);
        expect(next.objects).toBe(5);
        expect(next.passes).toBe(3);
        expect(next.startedAt).toBe(EARLIER);
        expect(next.measuredAt).toBe(AT);
        expect(next.resumeToken).toBe('t2');
        expect(next.partial).toBe(true);
    });

    it('clears the position and the partial flag when the listing ended', () => {
        const next = addChunk(seedFrom(stored()), { bucket: 'b', bytes: 25, objects: 1 }, AT);
        expect(next.resumeToken).toBeUndefined();
        expect(next.partial).toBe(false);
    });

    it('drops the accumulator and starts over on a restarted chunk', () => {
        const next = addChunk(seedFrom(stored()), { bucket: 'b', bytes: 7, objects: 1, nextToken: 't9', restarted: true }, AT);
        expect(next.bytes).toBe(7);
        expect(next.objects).toBe(1);
        expect(next.passes).toBe(1);
        expect(next.startedAt).toBe(AT);
    });

    it('records the prefix a scoped connection measured, and keeps it across chunks', () => {
        const first = addChunk(undefined, { bucket: 'b', bytes: 1, objects: 1, nextToken: 't' }, AT, 'team/');
        expect(first.prefix).toBe('team/');
        expect(addChunk(first, { bucket: 'b', bytes: 1, objects: 1 }, AT).prefix).toBe('team/');
    });
});

describe('isInvalidTokenRefusal', () => {
    it('accepts an SDK 400 naming an invalid token', () => {
        expect(isInvalidTokenRefusal({ name: 'InvalidArgument', $metadata: { httpStatusCode: 400 } })).toBe(true);
        expect(isInvalidTokenRefusal({ name: 'InvalidToken', $metadata: { httpStatusCode: 400 } })).toBe(true);
        expect(isInvalidTokenRefusal({ Code: 'InvalidArgument', $metadata: { httpStatusCode: 400 } })).toBe(true);
    });

    it('refuses everything else, so a transient failure never restarts a count', () => {
        expect(isInvalidTokenRefusal({ name: 'InvalidArgument', $metadata: { httpStatusCode: 500 } })).toBe(false);
        expect(isInvalidTokenRefusal({ name: 'InternalError', $metadata: { httpStatusCode: 400 } })).toBe(false);
        expect(isInvalidTokenRefusal({ name: 'NetworkingError' })).toBe(false);
        expect(isInvalidTokenRefusal({ name: 'AccessDenied', $metadata: { httpStatusCode: 403 } })).toBe(false);
        expect(isInvalidTokenRefusal(undefined)).toBe(false);
    });
});
