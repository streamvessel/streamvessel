import { Pipe, PipeTransform } from '@angular/core';
import { compactDate, fullDate } from './compact-date';

/**
 * The one way a list shows an object's date: `value | fileDate` is the compact column
 * text, `value | fileDate:'full'` the tooltip that carries the second and the zone. Both read
 * through `compact-date.ts`, which the Explorer's list formats with directly because it
 * caches per row.
 */
@Pipe({ name: 'fileDate', standalone: false })
export class FileDatePipe implements PipeTransform {
    transform(value: Date | string | number | null | undefined, form: 'compact' | 'full' = 'compact'): string {
        return form === 'full' ? fullDate(value) : compactDate(value);
    }
}
