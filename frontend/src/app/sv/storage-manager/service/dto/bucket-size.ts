/** One bounded piece of a count. */
export interface BucketSizeChunk {
    bucket: string;
    /** Counted by THIS chunk, not the running total. */
    bytes: number;
    objects: number;
    /** Where the next chunk starts. Absent when the listing reached the end. */
    nextToken?: string;
    /**
     * True when the position handed in was refused and the count started again from the
     * beginning. The caller drops whatever it had accumulated rather than double-counting.
     */
    restarted?: boolean;
}

/** What is stored, and what the card shows. */
export interface BucketSize {
    bucket: string;
    bytes: number;
    objects: number;
    source: 'walk' | 'metrics';
    /** Where to continue. Absent when the count is complete. */
    resumeToken?: string;
    /** True while `resumeToken` is set: the numbers are what has been counted so far, not a
     *  total in either direction. Objects deleted between passes were already added to an
     *  earlier chunk, so a resumed count can read ABOVE the bucket's current size; objects
     *  inserted before the resume position are never visited, so it can read below. Never a
     *  floor, never a ceiling — see the design spec §3. */
    partial: boolean;
    /** How many presses of Measure/Continue produced these numbers. 1 for a metrics reading. */
    passes: number;
    /** When the first chunk of this measurement was counted. */
    startedAt: string;
    /** When the most recent chunk landed. */
    measuredAt: string;
    /** The prefix the numbers cover, when the connection is scoped. */
    prefix?: string;
}

/** The provider's own stored-size figure. */
export interface BucketMetrics {
    bucket: string;
    bytes: number;
    objects: number;
    /** The timestamp of the datapoint, which is what "up to 48 h old" is measured against. */
    reportedAt: string;
}

/** Objects one contract call counts at most — the one bound the contract has. About fifty S3
 *  pages in practice; a provider answering fewer per page stops at the same object count. */
export const CHUNK_OBJECTS = 50_000;

/** Objects one press of Measure/Continue counts at most, after which the loop pauses with its
 *  position stored. */
export const MEASURE_CEILING_OBJECTS = 1_000_000;

/**
 * Provider round trips one chunk may make, whatever survives in them. A page can come back
 * empty — or nearly so — while still carrying a continuation token, so a budget spent only on
 * objects counted bounds a sparse prefix not at all, and bounds a provider that repeats a token
 * never. Fifty pages is what `CHUNK_OBJECTS` implies at S3's 1,000-key page; the ten on top are
 * the slack a sparse region needs. Mirrors the server's `PrefixScan.SPARE_REQUESTS`.
 */
export const CHUNK_PAGES = CHUNK_OBJECTS / 1_000 + 10;

/**
 * Chunks one press may run. `MEASURE_CEILING_OBJECTS` alone does not bound a press: a chunk that
 * exhausts its page budget in a sparse region counts almost nothing and still hands back a
 * position, so a press driven only by the object ceiling would loop for ever over a prefix with
 * millions of empty pages. Twenty-five is the twenty full chunks the object ceiling allows plus
 * five for the sparse ones.
 */
export const MAX_CHUNKS_PER_PRESS = MEASURE_CEILING_OBJECTS / CHUNK_OBJECTS + 5;

/**
 * The accumulator one press starts from: the stored reading when it has somewhere to continue
 * from, with its pass count raised by one, and nothing at all otherwise. A complete reading is
 * not continued — pressing Re-measure counts the bucket again from the beginning.
 */
export function seedFrom(from?: BucketSize): BucketSize | undefined {
    return from && from.resumeToken ? { ...from, passes: from.passes + 1 } : undefined;
}

/**
 * One chunk folded into the running reading. A `restarted` chunk replaces the accumulator
 * instead of adding to it: its objects came from a pass that started over at the beginning, so
 * adding them to what an earlier pass counted would double-count everything before the refused
 * position.
 */
export function addChunk(
    acc: BucketSize | undefined, chunk: BucketSizeChunk, at: string, prefix?: string,
): BucketSize {
    const base = chunk.restarted ? undefined : acc;
    return {
        bucket: chunk.bucket,
        bytes: (base?.bytes ?? 0) + chunk.bytes,
        objects: (base?.objects ?? 0) + chunk.objects,
        source: 'walk',
        // `|| undefined` because the cloud path's JSON carries `"nextToken": null` rather
        // than omitting the field, and a stored `resumeToken: null` would read as a position.
        resumeToken: chunk.nextToken || undefined,
        partial: !!chunk.nextToken,
        passes: base?.passes ?? 1,
        startedAt: base?.startedAt ?? at,
        measuredAt: at,
        prefix: prefix ?? base?.prefix ?? acc?.prefix,
    };
}

/**
 * The one failure that earns a restart: an explicit invalid-continuation-token refusal, which is
 * an HTTP 400 naming `InvalidArgument` or `InvalidToken`.
 *
 * Deliberately this narrow. A 5xx, a timeout or a dropped connection must surface as an ordinary
 * error and leave the stored position alone — reading one of those as "the token is bad" would
 * restart a nearly complete count and make the counter jump backwards, throwing away minutes of
 * walking for a failure a retry would have survived.
 */
export function isInvalidTokenRefusal(error: unknown): boolean {
    const err = error as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number }; status?: number };
    if (!err) {
        return false;
    }
    const status = err.$metadata?.httpStatusCode ?? err.status;
    const code = err.Code ?? err.name;
    return status === 400 && (code === 'InvalidArgument' || code === 'InvalidToken');
}
