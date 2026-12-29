/**
 * Part of an object. `end` is EXCLUSIVE, like `PartRange`'s. A whole object is not a span: it is
 * read with no Range header at all (see `ArchiveBytes`). A suffix is the object's last `suffix` bytes, which is how a zip's end records are found
 * without first asking how long the object is.
 */
export type ByteSpan = { start: number; end: number } | { suffix: number };

/** A span from a start, as a part of a copy reads it; `end` is exclusive. */
export type PartSpan = Extract<ByteSpan, { start: number }>;

/** The HTTP Range header for a span; its end is INCLUSIVE on the wire. */
export function rangeHeader(span: ByteSpan): string {
    if ('suffix' in span) {
        return `bytes=-${span.suffix}`;
    }
    return `bytes=${span.start}-${span.end - 1}`;
}

/**
 * Whether a response to `span` holds only what was asked for. A 206 does. A 200 is the whole
 * object, which is what a server that ignores Range sends, and is acceptable only when the
 * whole object is all that was asked for: a suffix, or a span from the start, at least as long as
 * the object.
 */
export function answersSpan(span: ByteSpan, status: number, contentLength: number | undefined): boolean {
    if (status === 206) { return true; }
    if (status !== 200) { return false; }
    if ('suffix' in span) { return contentLength !== undefined && contentLength <= span.suffix; }
    return span.start === 0 && contentLength !== undefined && contentLength <= span.end;
}

/** Raised when a server answered a ranged read with something other than the range. */
export class RangeNotHonoured extends Error {
    constructor() {
        super('The storage server ignored a request for part of the file, so the archive cannot be read in place.');
        this.name = 'RangeNotHonoured';
    }
}

/** An object's last `count` bytes, for a storage that answers no suffix range (Azure). */
export function lastBytes(size: number, count: number): PartSpan {
    return { start: Math.max(0, size - count), end: size };
}

/** The whole object's size, as an answer to a ranged read names it; undefined when hidden or unknown. */
export function sizeInContentRange(contentRange: string | null): number | undefined {
    const size = /\/(\d+)$/.exec(contentRange ?? '')?.[1];
    return size === undefined ? undefined : Number(size);
}

/** Raised when an object is not the revision that was asked for any more. */
export class ObjectChanged extends Error {
    constructor() {
        super('This file changed while it was being read. Try again.');
        this.name = 'ObjectChanged';
    }
}
