import { HttpErrorResponse } from '@angular/common/http';
import { UnsupportedOnTarget } from '../service/dto/unsupported-on-target';
import { BucketSize, MEASURE_CEILING_OBJECTS } from '../service/dto/bucket-size';
import { formatBytes } from './format-bytes';
import { actionLabel, DISAGREEMENT_NOTE, isOverCeiling, metricsFailureMessage, objectsLabel, sizeLabel, sourceLabel, } from './bucket-size-wording';

const complete: BucketSize = {
    bucket: 'b', bytes: 4_660_224_922_091, objects: 1_481_002, source: 'walk',
    partial: false, passes: 1, startedAt: '2026-09-21T14:02:00.000Z', measuredAt: '2026-09-21T14:02:00.000Z',
};
const partial: BucketSize = {
    ...complete, bytes: 4_617_089_827_143, objects: 1_200_000, resumeToken: 't',
    partial: true, passes: 3,
};
const metrics: BucketSize = {
    ...complete, source: 'metrics', objects: 1_480_915,
    startedAt: '2026-09-20T00:00:00.000Z', measuredAt: '2026-09-20T00:00:00.000Z',
};

describe('actionLabel', () => {
    it('offers Measure with nothing stored', () => expect(actionLabel(undefined)).toBe('Measure'));
    it('offers Continue while a reading is partial', () => expect(actionLabel(partial)).toBe('Continue'));
    it('offers Re-measure once a reading is complete', () => expect(actionLabel(complete)).toBe('Re-measure'));
    it('offers Re-measure for a metrics reading, which is never partial', () => expect(actionLabel(metrics)).toBe('Re-measure'));
});

describe('objectsLabel', () => {
    it('groups a counted number', () => expect(objectsLabel(complete)).toBe('1,481,002 objects'));

    // The words are about the count being unfinished; the styling is about the number. See the
    // plan's ruling — spec §7 and §8 each describe one half.
    it('says "over" only for an unfinished count that has reached the ceiling', () => {
        expect(objectsLabel({ ...partial, objects: MEASURE_CEILING_OBJECTS })).toBe('over 1,000,000 objects');
    });
    // The design's own example copy is a three-pass reading — so a total above the ceiling — and
    // renders as "over 1,000,000 objects". An unfinished count at or past the ceiling therefore
    // says "over", and only a count short of it states its running number.
    it('says "over" for an unfinished count past the ceiling too', () => {
        expect(objectsLabel(partial)).toBe('over 1,000,000 objects');
    });
    it('states the running number for a partial count short of the ceiling', () => {
        expect(objectsLabel({ ...partial, objects: 50_000 })).toBe('50,000 objects');
    });
    it('states the exact number once the count finished, however large', () => {
        expect(objectsLabel({ ...complete, objects: 2_000_000 })).toBe('2,000,000 objects');
    });
    it('styles on the number alone: a Stop at 50,000 is partial and is not a million', () => {
        expect(isOverCeiling({ ...partial, objects: 50_000 })).toBe(false);
        expect(isOverCeiling({ ...partial, objects: MEASURE_CEILING_OBJECTS })).toBe(true);
        expect(isOverCeiling({ ...complete, objects: 2_000_000 })).toBe(true);
    });
    // Never "1 objects" — a singular count still earns singular English, on both a finished
    // and an unfinished reading.
    it('pluralises correctly for a count of exactly one object', () => {
        expect(objectsLabel({ ...complete, objects: 1 })).toBe('1 object');
        expect(objectsLabel({ ...partial, objects: 1 })).toBe('1 object');
    });
});

describe('sizeLabel', () => {
    it('is the size alone when the count finished', () => expect(sizeLabel(complete)).toBe(`${formatBytes(complete.bytes)}`));
    it('says counted so far while partial — never "at least", which would claim a floor', () => {
        expect(sizeLabel(partial)).toBe(`${formatBytes(partial.bytes)} counted so far`);
        expect(sizeLabel(partial)).not.toContain('at least');
    });
});

describe('sourceLabel', () => {
    it('names counting, with the passes when there was more than one', () => {
        expect(sourceLabel(complete)).toBe('counted');
        expect(sourceLabel(partial)).toBe('counted in 3 passes');
    });
    it('names CloudWatch and its lag, and the template dates it from measuredAt', () => {
        // `readMetrics` stores the datapoint's own timestamp as `measuredAt`, so
        // "reported by CloudWatch … · 20 Sep" is true of the reading, never of the call.
        expect(sourceLabel(metrics)).toBe('reported by CloudWatch, up to 48 h old');
    });
});

describe('metricsFailureMessage', () => {
    it('says counting still works when the keys cannot read CloudWatch', () => {
        expect(metricsFailureMessage({ name: 'AccessDenied' }))
            .toBe('These keys cannot read CloudWatch. Counting still works.');
    });
    it('passes through the region the empty answer was read for', () => {
        expect(metricsFailureMessage({ name: 'NoMetricData', message: 'CloudWatch has no figure for this bucket in eu-west-1.' }))
            .toBe('CloudWatch has no figure for this bucket in eu-west-1. Counting still works.');
    });
    it('says CloudWatch is not offered here for an unsupported target', () => {
        expect(metricsFailureMessage(new UnsupportedOnTarget('readBucketMetrics', 'desktop')))
            .toBe('CloudWatch is not available here. Counting is the only way on this connection.');
    });
    it('falls back to the error\'s own message', () => {
        expect(metricsFailureMessage({ message: 'socket closed' })).toBe('Could not read CloudWatch. socket closed');
    });

    // The cloud path reports the same three cases as HTTP statuses, so the mapping reads both.
    it('reads the cloud path\'s statuses the same way', () => {
        expect(metricsFailureMessage({ status: 501, message: 'NotImplemented' }))
            .toBe('CloudWatch is not available here. Counting is the only way on this connection.');
        expect(metricsFailureMessage({ status: 403, message: 'AccessDenied' }))
            .toBe('These keys cannot read CloudWatch. Counting still works.');
        // Built as a REAL HttpErrorResponse, because that class always overwrites `.message` with
        // "Http failure response for <url>: 409 Conflict" — a hand-rolled `{status, error}` object
        // does not, and a test using one passed while the card showed a URL instead of the region.
        const conflict = new HttpErrorResponse({
            status: 409, statusText: 'Conflict', url: 'https://x/be/api/s3/object/bucket/metrics',
            error: { message: 'CloudWatch has no figure for this bucket in eu-west-1.' },
        });
        expect(metricsFailureMessage(conflict))
            .toBe('CloudWatch has no figure for this bucket in eu-west-1. Counting still works.');
    });
});

describe('DISAGREEMENT_NOTE', () => {
    it('names every cause, not only versioning', () => {
        expect(DISAGREEMENT_NOTE).toContain('noncurrent');
        expect(DISAGREEMENT_NOTE).toContain('delete marker');
        expect(DISAGREEMENT_NOTE).toContain('incomplete multipart');
        expect(DISAGREEMENT_NOTE).toContain('storage class');
    });
});
