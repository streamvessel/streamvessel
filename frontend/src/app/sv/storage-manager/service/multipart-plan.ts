const MIB = 1024 * 1024;

/** S3's single-PUT cap. Above this size no single-PUT fallback exists. */
export const MAX_SINGLE_PUT_BYTES = 5 * 1024 ** 3;
/** S3's maximum object size. */
export const MAX_MULTIPART_BYTES = 5 * 1024 ** 4;
export const MIN_PART_BYTES = 32 * MIB;
/** Above this, web mode goes multipart — so anything above it is >= 2 parts. */
export const MULTIPART_THRESHOLD_BYTES = MIN_PART_BYTES;

/** Whether an object this size goes up in one request rather than in parts. */
export function goesUpInOneRequest(size: number): boolean {
    return size <= MULTIPART_THRESHOLD_BYTES;
}
export const MAX_PARTS = 10_000;
/** The backend signs at most this many part numbers per request. */
export const MAX_PARTS_PER_PRESIGN = 100;
/** Concurrent part PUTs. Bounds what XHR holds in memory: this many part bodies. */
export const PART_CONCURRENCY = 3;
/**
 * Files at or under the multipart threshold uploading at once on an S3 connection. Each is a
 * request or two of mostly round trip, so running several hides the latency. Kept so that this
 * many plus one large file's PART_CONCURRENCY stays near the browser's six connections per host,
 * which listings and previews of the same bucket share.
 */
export const SMALL_FILE_UPLOAD_CONCURRENCY = 4;

/** A browser relay's part: fixed, unlike the uploader's floor, because a relayed part is resident
 *  in memory, and letting it grow with the object would make the footprint unbounded. */
export const RELAY_PART_BYTES = 16 * MIB;
/** Two keeps both directions of a relay busy — at one the link idles while each part is read. */
export const RELAY_PART_CONCURRENCY = 2;
/** The largest object a browser relay can carry: S3's part limit at the relay's part size. */
export const RELAY_MAX_OBJECT_BYTES = MAX_PARTS * RELAY_PART_BYTES;

/** The part size of a relay, grown past RELAY_PART_BYTES only for an object that would otherwise
 *  need more than MAX_PARTS: memory then grows with the object, by a part per 10,000 parts' worth. */
export function relayPartSize(size: number): number {
    return partSizeAtLeast(RELAY_PART_BYTES, size);
}

/** S3's ceiling on one CopyObject. Above it a copy goes part by part, server-side. */
export const MAX_SINGLE_COPY_BYTES = 5 * 1024 ** 3;
/** A copied part moves no byte through the browser, so it holds no memory here: its size only
 *  trades request count against parallelism. Matches the server's ServerSideMultipartCopy. */
export const COPY_PART_BYTES = 256 * MIB;
export const COPY_PART_CONCURRENCY = 8;

/** The copy part size, grown only when the object would otherwise need more than MAX_PARTS. */
export function copyPartSize(size: number): number {
    return partSizeAtLeast(COPY_PART_BYTES, size);
}

/** `floor`, or the smallest whole-MiB part that fits `size` in MAX_PARTS, whichever is larger. */
function partSizeAtLeast(floor: number, size: number): number {
    return Math.max(floor, Math.ceil(size / MAX_PARTS / MIB) * MIB);
}

export interface PartPlan {
    partSize: number;
    count: number;
}

/**
 * Must stay a function of `size` alone: the backend recognises a retried completion by comparing
 * the manifest's part count against the object's ETag suffix, so a restart that re-planned
 * differently could never be reconciled.
 */
export function planParts(size: number): PartPlan {
    const partSize = partSizeAtLeast(MIN_PART_BYTES, size);
    return { partSize, count: Math.ceil(size / partSize) };
}

/** Part numbers are 1-based. */
export function sliceRange(partNumber: number, partSize: number, size: number): { start: number, end: number } {
    const start = (partNumber - 1) * partSize;
    return { start, end: Math.min(start + partSize, size) };
}

export function partNumberWindows(count: number, windowSize = MAX_PARTS_PER_PRESIGN): number[][] {
    const windows: number[][] = [];
    for (let first = 1; first <= count; first += windowSize) {
        const length = Math.min(windowSize, count - first + 1);
        windows.push(Array.from({ length }, (_, index) => first + index));
    }
    return windows;
}
