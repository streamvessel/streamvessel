import { sameEtag } from './etag';

export type ExposureVerdict = 'public' | 'private' | 'unknown';

/** Why a reading is `unknown`. Absent on `public` and `private`. */
export type UnknownReason =
    | 'blocked' | 'timeout' | 'network' | 'empty'
    | 'unsupported' | 'unaddressable' | 'inconclusive' | 'status';

/** What a probe answered. Structural, so this DTO never imports a runtime adapter. */
export interface ProbeAnswerLike {
    status: number;
    etag?: string;
    contentRange?: string;
    contentType?: string;
    failure?: 'blocked' | 'timeout' | 'network';
}

/** The key the objects probe asks about, with what the authenticated listing recorded for it. */
export interface ProbedKey {
    key: string;
    /** Either may be absent — a provider can omit both — and corroboration then has nothing
     *  to check, so the reading stays `unknown` rather than becoming proof of anything. */
    size?: number;
    etag?: string;
}

export interface Reading {
    verdict: ExposureVerdict;
    reason?: UnknownReason;
}

export interface BucketExposure {
    bucket: string;
    listing: ExposureVerdict;
    objects: ExposureVerdict;
    listingReason?: UnknownReason;
    objectsReason?: UnknownReason;
    probedKey?: string;
    checkedAt: string;
}

export function isPublic(exposure: Pick<BucketExposure, 'listing' | 'objects'>): boolean {
    return exposure.listing === 'public' || exposure.objects === 'public';
}

/** Both readings share everything except what makes a 200 proof. */
function refusalOrStatus(answer: ProbeAnswerLike): Reading {
    if (answer.status === 401 || answer.status === 403) {
        return { verdict: 'private' };
    }
    // Nothing came back. `blocked` is the safe default: a concrete that cannot tell its
    // failures apart reports it, and an opaque redirect arrives here the same way.
    if (answer.status === 0) {
        return { verdict: 'unknown', reason: answer.failure ?? 'blocked' };
    }
    return { verdict: 'unknown', reason: 'status' };
}

export function listingVerdict(answer: ProbeAnswerLike): Reading {
    if (answer.status === 200) {
        return (answer.contentType ?? '').toLowerCase().includes('xml')
            ? { verdict: 'public' }
            : { verdict: 'unknown', reason: 'inconclusive' };
    }
    return refusalOrStatus(answer);
}

export function objectVerdict(answer: ProbeAnswerLike, probed: ProbedKey): Reading {
    if (answer.status === 200 || answer.status === 206) {
        return corroborates(answer, probed)
            ? { verdict: 'public' }
            : { verdict: 'unknown', reason: 'inconclusive' };
    }
    return refusalOrStatus(answer);
}

/** `bytes 0-0/12345` — the total after the slash is the object's size. */
function sizeFromContentRange(range?: string): number | undefined {
    const total = /\/(\d+)\s*$/.exec(range ?? '');
    return total ? Number(total[1]) : undefined;
}

/** An ETag present on both sides is the stronger signal and decides it outright — falling
 *  through to a size comparison on a *mismatched* ETag would let a coincidental size match
 *  (a captive portal, a wrong host) corroborate a response that just proved it wasn't the
 *  probed object. Size is only consulted when neither side offers an ETag to compare. */
function corroborates(answer: ProbeAnswerLike, probed: ProbedKey): boolean {
    if (answer.etag && probed.etag) {
        return sameEtag(answer.etag, probed.etag);
    }
    const total = sizeFromContentRange(answer.contentRange);
    return total !== undefined && probed.size !== undefined && total === probed.size;
}

/** The two readings that are decided before any request is made. Frozen: these are shared
 *  module-level instances, and every reader must be handed the same one, never one it can
 *  mutate for the next reader. */
export const unaddressable: Reading = Object.freeze({ verdict: 'unknown', reason: 'unaddressable' });
export const unsupportedReading: Reading = Object.freeze({ verdict: 'unknown', reason: 'unsupported' });
