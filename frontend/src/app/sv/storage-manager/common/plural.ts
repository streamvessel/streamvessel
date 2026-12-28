/** `1 file`, `2 files`: a count and a noun that takes a plain -s. */
export function plural(count: number, one: string): string {
    return `${count} ${one}${count === 1 ? '' : 's'}`;
}
