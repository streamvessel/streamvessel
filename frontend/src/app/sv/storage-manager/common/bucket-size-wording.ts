import { BucketSize, MEASURE_CEILING_OBJECTS } from '../service/dto/bucket-size';
import { UnsupportedOnTarget } from '../service/dto/unsupported-on-target';
import { formatBytes } from './format-bytes';

/** Spec §8's sentences, as pure functions over a stored (or running) `BucketSize`, so the
 *  card's own spec is about which action a stored state offers rather than about string
 *  assembly. */

/** Measure with nothing stored, Continue while a reading is partial, Re-measure once it is
 *  complete — a metrics reading is never partial, so it always offers Re-measure too. */
export function actionLabel(size?: Pick<BucketSize, 'partial'>): string {
    if (!size) {
        return 'Measure';
    }
    return size.partial ? 'Continue' : 'Re-measure';
}

/**
 * A reading with nothing stored never reaches here (the template renders no size at all for
 * one — see the card). "over N objects" reads only for an unfinished (`partial`) count whose
 * number has reached or passed the ceiling — a single Stop landing exactly on the ceiling and
 * a count that crossed it over several passes both read this way (the design's own example
 * copy is a three-pass reading above the ceiling rendering as "over 1,000,000 objects"). A
 * finished count always states its own exact number, however large that number is, and a
 * partial count short of the ceiling states its exact number too. The styling half of this
 * column (`isOverCeiling`) keys on the number alone, whether or not the count is finished;
 * this is the wording half, which additionally keys on the count still being unfinished.
 */
export function objectsLabel(size: BucketSize): string {
    if (size.partial && size.objects >= MEASURE_CEILING_OBJECTS) {
        return `over ${MEASURE_CEILING_OBJECTS.toLocaleString('en-US')} objects`;
    }
    return size.objects === 1 ? '1 object' : `${size.objects.toLocaleString('en-US')} objects`;
}

/** Styling only: does the counted number pass the ceiling, whatever `partial` says. A single
 *  Stop at 50,000 is `partial` too, and is not "over a million". */
export function isOverCeiling(size: BucketSize): boolean {
    return size.objects >= MEASURE_CEILING_OBJECTS;
}

/** Never "at least N" — a resumed count can read above the bucket's true size as well as
 *  below (objects deleted between passes were already counted), so no wording may claim a
 *  bound in either direction. "Counted so far" says only that the count is unfinished. */
export function sizeLabel(size: BucketSize): string {
    const bytes = formatBytes(size.bytes);
    return size.partial ? `${bytes} counted so far` : bytes;
}

/** Names counting, with the number of passes when there was more than one; names CloudWatch
 *  and its lag otherwise. The template appends `measuredAt`'s own date — CloudWatch's
 *  datapoint timestamp for a metrics reading, never the moment of the call. */
export function sourceLabel(size: BucketSize): string {
    if (size.source === 'metrics') {
        return 'reported by CloudWatch, up to 48 h old';
    }
    return size.passes > 1 ? `counted in ${size.passes} passes` : 'counted';
}

/** Where a count and CloudWatch's own figure disagree, naming every cause rather than only
 *  versioning (spec §8). */
export const DISAGREEMENT_NOTE =
    'CloudWatch counts noncurrent versions and delete markers, and the parts of incomplete ' +
    'multipart uploads, which a count of current objects never sees — the Maintenance page ' +
    'reports those parts separately. A count, in turn, sees every object but does not tell ' +
    'apart storage classes that bill differently.';

const CLOUDWATCH_UNAVAILABLE = 'CloudWatch is not available here. Counting is the only way on this connection.';
const CLOUDWATCH_ACCESS_DENIED = 'These keys cannot read CloudWatch. Counting still works.';

/**
 * `readMetrics`'s failure, worded. The device path raises the SDK's own error (or
 * `UnsupportedOnTarget`), whose only signal is its `name`; the cloud path raises an
 * `HttpErrorResponse`, whose signal is `status` plus whatever the backend's body carried in
 * `error`. One mapping reads both, because the two paths report the same three cases —
 * unsupported here, access denied, nothing to report — under different shapes.
 */
export function metricsFailureMessage(error: unknown): string {
    if (error instanceof UnsupportedOnTarget) {
        return CLOUDWATCH_UNAVAILABLE;
    }
    const err = error as {
        name?: string; message?: string; status?: number;
        error?: { message?: string; detail?: string };
    } | null | undefined;
    const name = err?.name;
    const status = err?.status;
    if (name === 'NotImplemented' || status === 501) {
        return CLOUDWATCH_UNAVAILABLE;
    }
    if (name === 'AccessDenied' || status === 403) {
        return CLOUDWATCH_ACCESS_DENIED;
    }
    if (name === 'NoMetricData' || status === 409) {
        // The BODY first, and `message` only as the device path's fallback. `HttpErrorResponse`
        // always sets its own `message` to "Http failure response for <url>: 409 Conflict", so
        // reading that first put a URL and a status code on screen where §8 promises the region
        // that was queried — the one thing this sentence exists to name.
        const message = err?.error?.message ?? err?.error?.detail ?? err?.message ?? '';
        return `${message} Counting still works.`;
    }
    return `Could not read CloudWatch. ${err?.message ?? ''}`;
}
