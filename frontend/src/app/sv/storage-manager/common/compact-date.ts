/**
 * Dates for a list column, in the reader's own locale ("Oct 20, 18:09" or "Oct 20, 6:09 PM"):
 * this year's to the minute, an older one to the day ("Oct 20, 2025"), which keeps the
 * column narrow enough that it never needs an ellipsis. `fullDate` is the tooltip that
 * carries the rest.
 *
 * `locale` is for specs; left out, `Intl` takes the browser's language. Angular's
 * `LOCALE_ID` is not used because it is en-US for every reader.
 */
export function compactDate(value: Date | string | number | null | undefined,
                            now: Date = new Date(), locale?: string): string {
    const date = toDate(value);
    if (!date) {
        return '';
    }
    return formatter(locale, date.getFullYear() === now.getFullYear() ? 'thisYear' : 'older').format(date);
}

/** Date and time to the minute, for one value on its own ("Oct 20, 2026, 6:09 PM"). */
export function shortDateTime(value: Date | string | number | null | undefined, locale?: string): string {
    const date = toDate(value);
    return date ? formatter(locale, 'short').format(date) : '';
}

/** The whole date and time, to the second, with the zone named. */
export function fullDate(value: Date | string | number | null | undefined, locale?: string): string {
    const date = toDate(value);
    return date ? formatter(locale, 'full').format(date) : '';
}

const FORMATS = {
    thisYear: { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' },
    older: { year: 'numeric', month: 'short', day: 'numeric' },
    short: { dateStyle: 'medium', timeStyle: 'short' },
    full: { dateStyle: 'medium', timeStyle: 'long' },
} satisfies Record<string, Intl.DateTimeFormatOptions>;

// Built once per locale and form: a list column formats every rendered row on every
// change-detection pass, and constructing a formatter costs far more than using one.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(locale: string | undefined, form: keyof typeof FORMATS): Intl.DateTimeFormat {
    const key = `${locale ?? ''}|${form}`;
    let made = formatters.get(key);
    if (!made) {
        made = new Intl.DateTimeFormat(locale, FORMATS[form]);
        formatters.set(key, made);
    }
    return made;
}

/** A date from what a listing or a header carries; null for nothing, or for text that does not parse. */
export function toDate(value: Date | string | number | null | undefined): Date | null {
    if (value === null || value === undefined || value === '') {
        return null;
    }
    const date = value instanceof Date ? value : new Date(value);
    return isNaN(date.getTime()) ? null : date;
}
