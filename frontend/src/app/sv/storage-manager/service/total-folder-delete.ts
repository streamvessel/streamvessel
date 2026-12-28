import { map, OperatorFunction, pipe, reduce, tap } from 'rxjs';
import { DeletedObjects, DeleteStoppedError, DeleteSummary } from './dto/delete-summary';
import { PartialDeleteError } from './dto/partial-delete-error';

/** Emits exactly once; throws PartialDeleteError if a key was refused, else DeleteStoppedError if pages were left unsent. */
export function totalFolderDelete(onDeleted?: DeletedObjects,
                                  stoppedEarly?: () => boolean): OperatorFunction<DeleteSummary, DeleteSummary> {
    return pipe(
        tap(page => onDeleted?.({ count: page.deleted, keys: page.keys })),
        reduce((total, page) => ({
            deleted: total.deleted + page.deleted,
            errors: total.errors.concat(page.errors),
        }), { deleted: 0, errors: [] } as DeleteSummary),
        // The same refused key can come back on more than one page.
        map(summary => ({ ...summary, errors: [...new Map(summary.errors.map(failure => [failure.key, failure])).values()] })),
        tap(summary => {
            if (summary.errors.length) {
                throw new PartialDeleteError(summary.deleted, summary.errors, !!stoppedEarly?.());
            }
            if (stoppedEarly?.()) {
                throw new DeleteStoppedError();
            }
        }),
    );
}
