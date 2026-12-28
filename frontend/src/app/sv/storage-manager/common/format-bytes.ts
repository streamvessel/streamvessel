import filesize from 'filesize';

/** Bytes for copy. The screen renders the same numbers through the `filesize` pipe, so this
 *  delegates to the same package: one upload must not read as two different sizes. */
export function formatBytes(bytes: number): string {
    return filesize(bytes);
}

/**
 * A size where space is short and the figure changes as you watch: three significant digits,
 * "210 MB" and "12.6 MB" rather than "209.72 MB". A transfer row shows two of these and a rate
 * beside a name, and two decimals left the name a few letters wide.
 */
export function compactBytes(bytes: number): string {
    const [number, unit] = compactParts(bytes);
    return `${number} ${unit}`;
}

/**
 * Three significant digits, without padding zeros, which claim an accuracy a running figure
 * lacks. Rounding up to 1000 of a unit moves to the next one: 999.6 kB reads "1 MB", not
 * "1000 kB".
 */
function compactParts(bytes: number, exponent?: number): [number, string] {
    const { value, symbol, exponent: used } = filesize(bytes, { output: 'object', round: 2, exponent }) as
        { value: number; symbol: string; exponent: number };
    const rounded = Number(value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2));
    return rounded >= 1000 && used < 8 ? compactParts(bytes, used + 1) : [rounded, symbol];
}

/** "4.19 of 9.44 MB": two sizes in one unit say it once. */
export function compactBytesOf(part: number, whole: number): string {
    const [partNumber, partUnit] = compactParts(part);
    const [wholeNumber, wholeUnit] = compactParts(whole);
    return partUnit === wholeUnit
        ? `${partNumber} of ${wholeNumber} ${wholeUnit}`
        : `${partNumber} ${partUnit} of ${wholeNumber} ${wholeUnit}`;
}

/** A size column's text: blank where there is no size (a folder, a decoded `.gz`), which
 *  `filesize` would otherwise throw on. */
export function sizeLabel(bytes: number | null | undefined): string {
    return bytes === undefined || bytes === null ? '' : formatBytes(bytes);
}

/** A phone row's second line, "328.75 kB · Oct 20, 18:09", either half alone if the other is missing. */
export function sizeAndDate(bytes: number | null | undefined, date: string): string {
    return [sizeLabel(bytes), date].filter(Boolean).join(' · ');
}

/** The exact count behind a rounded size, for its tooltip; null where there is no size. */
export function exactBytes(bytes: number | null | undefined): string | null {
    return bytes === undefined || bytes === null ? null : `${bytes.toLocaleString()} bytes`;
}
