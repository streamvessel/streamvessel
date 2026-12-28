import { OperatorFunction, reduce } from 'rxjs';
import { S3Object } from '../service/dto/s3-object';

/**
 * Collapses a folder listing's per-page emissions into one array.
 *
 * Seeded so an empty listing still emits `[]` rather than nothing, and `concat` rather than `push`
 * because the seed is captured once and would otherwise be shared across re-subscriptions.
 */
export function collapseListingPages(): OperatorFunction<S3Object[], S3Object[]> {
    return reduce((all: S3Object[], page: S3Object[]) => all.concat(page), [] as S3Object[]);
}
