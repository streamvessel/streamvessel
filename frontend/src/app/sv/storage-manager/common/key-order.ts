const utf8 = new TextEncoder();

/**
 * Orders two keys as S3 lists them: by their UTF-8 bytes. JavaScript's own comparison uses UTF-16
 * code units, which puts characters outside the Basic Multilingual Plane in a different place.
 */
export function compareKeys(a: string, b: string): number {
    const left = utf8.encode(a);
    const right = utf8.encode(b);
    const shorter = Math.min(left.length, right.length);
    for (let i = 0; i < shorter; i++) {
        if (left[i] !== right[i]) { return left[i] - right[i]; }
    }
    return left.length - right.length;
}

/** The key S3 lists last, or undefined for none. */
export function lastKey(keys: readonly string[]): string | undefined {
    return keys.reduce<string | undefined>((last, key) => last === undefined || compareKeys(key, last) > 0 ? key : last, undefined);
}
