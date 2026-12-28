/**
 * Whether two ETags name one object. Providers differ in whether they quote it, and a proxy may add
 * or drop the weak marker, so `W/"abc"`, `"abc"` and `abc` are the same.
 */
export function sameEtag(a: string | undefined, b: string | undefined): boolean {
    if (a === undefined || b === undefined) { return false; }
    const bare = (raw: string) => raw.trim().replace(/^W\//i, '').replace(/"/g, '');
    return bare(a) !== '' && bare(a) === bare(b);
}
