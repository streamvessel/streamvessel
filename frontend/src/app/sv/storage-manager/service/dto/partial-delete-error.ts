import { DeleteFailure } from './delete-summary';

/** Some keys under a prefix were rejected by S3; the rest were deleted. */
export class PartialDeleteError extends Error {
    /** `stopped`: a stop also left pages unsent. */
    constructor(readonly deleted: number, readonly errors: DeleteFailure[], readonly stopped = false) {
        super(`${errors.length} of ${deleted + errors.length} objects could not be deleted `
            + `(first: ${errors[0].key} — ${errors[0].code})`);
        this.name = 'PartialDeleteError';
    }
}
