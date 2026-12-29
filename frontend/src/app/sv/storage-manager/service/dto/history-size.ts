import { VersionCursor } from './object-version';

/** One bounded piece of a walk over a bucket's history, as `GET /object/bucket/versions/size` answers it. */
export interface HistorySizeChunk {
    /** Old versions' bytes counted by THIS chunk: what history costs beyond the files as they are now. */
    noncurrentBytes: number;
    noncurrentVersions: number;
    /** Delete markers, deleted files' included. */
    deleteMarkers: number;
    /** Every entry the chunk listed, current versions included. */
    entries: number;
    /** Where the next chunk starts; absent when the walk reached the end. */
    next?: VersionCursor;
}

/** What is stored per bucket, and what the versioning card shows. */
export interface HistorySize {
    bucket: string;
    noncurrentBytes: number;
    noncurrentVersions: number;
    deleteMarkers: number;
    /** Where to continue; absent once the whole history was walked. */
    resumeFrom?: VersionCursor;
    /** True while `resumeFrom` is set: the numbers are what was counted so far. */
    partial: boolean;
    passes: number;
    startedAt: string;
    measuredAt: string;
    /** Whether a lifecycle rule removed old versions when this was measured; the "needs attention" rule reads it. */
    expiryRule: boolean;
    /** The prefix the numbers cover, when the connection is scoped. */
    prefix?: string;
}

/**
 * Old versions past this, with no rule expiring them, mark the bucket as needing attention. 5 GiB is
 * where history starts to show on a bill at any provider's price (S3 Standard about $0.12 a month,
 * Wasabi's and B2's similar) and, with nothing removing it, it only grows. A smaller history is
 * normal for a bucket with versioning on and is no finding.
 */
export const HISTORY_ATTENTION_BYTES = 5 * 1024 ** 3;

/** Whether this bucket's history is a finding: measured past the threshold, with nothing expiring it. */
export function historyNeedsAttention(history: HistorySize | undefined): boolean {
    return !!history && !history.expiryRule && history.noncurrentBytes >= HISTORY_ATTENTION_BYTES;
}

/** Adds a chunk to the reading, or starts one. */
export function addHistoryChunk(acc: HistorySize | undefined, bucket: string, chunk: HistorySizeChunk,
                                at: string, expiryRule: boolean, prefix?: string): HistorySize {
    return {
        bucket,
        noncurrentBytes: (acc?.noncurrentBytes ?? 0) + chunk.noncurrentBytes,
        noncurrentVersions: (acc?.noncurrentVersions ?? 0) + chunk.noncurrentVersions,
        deleteMarkers: (acc?.deleteMarkers ?? 0) + chunk.deleteMarkers,
        resumeFrom: chunk.next,
        partial: !!chunk.next,
        passes: acc?.passes ?? 1,
        startedAt: acc?.startedAt ?? at,
        measuredAt: at,
        expiryRule,
        ...(prefix ? { prefix } : {}),
    };
}

/** A stored reading as the seed of the next press: continued when partial, dropped when complete. */
export function seedHistory(stored: HistorySize | undefined): HistorySize | undefined {
    return stored?.partial && stored.resumeFrom ? { ...stored, passes: stored.passes + 1 } : undefined;
}
