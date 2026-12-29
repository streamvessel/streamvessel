/** One key S3 refused to delete, from a `DeleteObjects` response's `Errors[]`. */
export interface DeleteFailure {
    key: string;
    code: string;
}

/** The outcome of deleting every key under a prefix, accumulated across pages. */
export interface DeleteSummary {
    deleted: number;
    errors: DeleteFailure[];
    /** One page's deleted keys, where the storage names them. */
    keys?: string[];
}

/** One page of a folder delete: its count, not a running total, and the keys where known. */
export interface DeletedPage {
    count: number;
    keys?: readonly string[];
}

export type DeletedObjects = (page: DeletedPage) => void;

/** Asks a folder delete to send no further page; the page in flight still finishes. */
export interface StopSignal {
    readonly requested: boolean;
}

/**
 * A delete the person called off themselves: offered for a permanent delete (This PC's Recycle Bin
 * would not take it), they chose to keep it. Not a failure: its message says what was kept, and why.
 */
export class DeleteDeclinedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'DeleteDeclinedError';
    }
}

/** A folder delete that stopped on request with objects still left under it. */
export class DeleteStoppedError extends Error {
    constructor() {
        super('Stopped.');
        this.name = 'DeleteStoppedError';
    }
}
