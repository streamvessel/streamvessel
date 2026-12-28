import { listingVerdict, objectVerdict, isPublic, ProbedKey } from './bucket-exposure';

const KEY: ProbedKey = { key: 'video/clip.mp4', size: 12345, etag: '"abc123"' };

describe('bucket exposure verdicts', () => {
    it('reads a listing as public only when the answer is XML', () => {
        expect(listingVerdict({ status: 200, contentType: 'application/xml' })).toEqual({ verdict: 'public' });
        expect(listingVerdict({ status: 200, contentType: 'text/html' }))
            .toEqual({ verdict: 'unknown', reason: 'inconclusive' });
        expect(listingVerdict({ status: 200 })).toEqual({ verdict: 'unknown', reason: 'inconclusive' });
    });

    it('reads an explicit refusal as private, and nothing else', () => {
        expect(listingVerdict({ status: 403 })).toEqual({ verdict: 'private' });
        expect(listingVerdict({ status: 401 })).toEqual({ verdict: 'private' });
        expect(listingVerdict({ status: 404 })).toEqual({ verdict: 'unknown', reason: 'status' });
        expect(listingVerdict({ status: 400 })).toEqual({ verdict: 'unknown', reason: 'status' });
        expect(listingVerdict({ status: 405 })).toEqual({ verdict: 'unknown', reason: 'status' });
        expect(listingVerdict({ status: 501 })).toEqual({ verdict: 'unknown', reason: 'status' });
        expect(listingVerdict({ status: 302 })).toEqual({ verdict: 'unknown', reason: 'status' });
    });

    it('carries the probe failure through when nothing came back', () => {
        expect(listingVerdict({ status: 0, failure: 'timeout' })).toEqual({ verdict: 'unknown', reason: 'timeout' });
        expect(listingVerdict({ status: 0, failure: 'blocked' })).toEqual({ verdict: 'unknown', reason: 'blocked' });
        expect(listingVerdict({ status: 0, failure: 'network' })).toEqual({ verdict: 'unknown', reason: 'network' });
        expect(listingVerdict({ status: 0 })).toEqual({ verdict: 'unknown', reason: 'blocked' });
    });

    it('reads an object as public only when the answer corroborates the key it asked for', () => {
        expect(objectVerdict({ status: 206, contentRange: 'bytes 0-0/12345' }, KEY)).toEqual({ verdict: 'public' });
        expect(objectVerdict({ status: 200, etag: '"abc123"' }, KEY)).toEqual({ verdict: 'public' });
        expect(objectVerdict({ status: 200, etag: 'W/"abc123"' }, KEY)).toEqual({ verdict: 'public' });
        expect(objectVerdict({ status: 206, contentRange: 'bytes 0-0/999' }, KEY))
            .toEqual({ verdict: 'unknown', reason: 'inconclusive' });
        expect(objectVerdict({ status: 200, etag: '"other"' }, KEY))
            .toEqual({ verdict: 'unknown', reason: 'inconclusive' });
        expect(objectVerdict({ status: 200, contentType: 'text/html' }, KEY))
            .toEqual({ verdict: 'unknown', reason: 'inconclusive' });
    });

    // BL-2/BL-3: a listing that recorded neither a size nor an ETag for the probed key must
    // never read as corroborated — that is what let a bare 200 read `public` with no evidence
    // at all, and what threw when `sameEtag` was handed an undefined recorded ETag.
    it('never corroborates a probed key the listing recorded no evidence for', () => {
        const NO_EVIDENCE: ProbedKey = { key: 'video/clip.mp4' };
        expect(objectVerdict({ status: 200 }, NO_EVIDENCE))
            .toEqual({ verdict: 'unknown', reason: 'inconclusive' });
        expect(objectVerdict({ status: 200, contentType: 'text/html' }, NO_EVIDENCE))
            .toEqual({ verdict: 'unknown', reason: 'inconclusive' });
        expect(objectVerdict({ status: 200, etag: '"abc123"' }, NO_EVIDENCE))
            .toEqual({ verdict: 'unknown', reason: 'inconclusive' });
        // `bytes 0-0/*` — S3's unsatisfied-total form — names no size to compare against.
        expect(objectVerdict({ status: 206, contentRange: 'bytes 0-0/*' }, KEY))
            .toEqual({ verdict: 'unknown', reason: 'inconclusive' });
    });

    // A mismatched ETag is stronger evidence than a size match is weak: an answer that
    // names the wrong object must not be rescued by a size that happens to agree, or a
    // captive portal, wrong host, or CDN edge answering with the right byte count but the
    // wrong content would corroborate. Once both sides offer an ETag, it alone decides.
    it('refuses to let a matching size rescue a mismatched ETag', () => {
        expect(objectVerdict({ status: 206, etag: '"other"', contentRange: 'bytes 0-0/12345' }, KEY))
            .toEqual({ verdict: 'unknown', reason: 'inconclusive' });
    });

    // Two empty ETags are equal as strings and prove nothing, so `sameEtag` refuses a bare
    // one on both sides. Nothing else in this suite stands on that guard: deleting it leaves
    // every other assertion green while a pair of `""` headers reads as a public bucket.
    it('does not let a bare ETag corroborate another bare ETag', () => {
        expect(objectVerdict({ status: 200, etag: '""' }, { key: 'k.bin', size: 99, etag: '""' }))
            .toEqual({ verdict: 'unknown', reason: 'inconclusive' });
        expect(objectVerdict({ status: 200, etag: 'W/""' }, { key: 'k.bin', size: 99, etag: '""' }))
            .toEqual({ verdict: 'unknown', reason: 'inconclusive' });
    });

    it('calls a bucket public when either reading is', () => {
        const base = { bucket: 'b', checkedAt: 'now' };
        expect(isPublic({ ...base, listing: 'public', objects: 'private' })).toBe(true);
        expect(isPublic({ ...base, listing: 'private', objects: 'public' })).toBe(true);
        expect(isPublic({ ...base, listing: 'unknown', objects: 'unknown' })).toBe(false);
        expect(isPublic({ ...base, listing: 'private', objects: 'private' })).toBe(false);
    });
});
