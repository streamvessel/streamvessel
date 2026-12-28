export interface ParsedBucketPath {
    bucket: string;
    prefix: string;
}

/** Split `s3://bucket/prefix`, `/bucket/prefix` or `bucket/prefix` into its parts. */
export function parseBucketPath(raw?: string): ParsedBucketPath {
    if (!raw) return { bucket: '', prefix: '' };
    let s = raw.trim();
    if (s.startsWith('s3://')) s = s.slice(5);
    s = s.replace(/^\/+/, '');
    const slash = s.indexOf('/');
    if (slash === -1) return { bucket: s, prefix: '' };
    return { bucket: s.slice(0, slash), prefix: s.slice(slash + 1) };
}

/** Canonical `bucket/prefix/` form, with a guaranteed trailing slash on a non-empty prefix. */
export function normalizeBucketPath(raw?: string): string {
    const { bucket, prefix } = parseBucketPath(raw);
    if (!bucket) return '';
    if (!prefix) return bucket;
    return prefix.endsWith('/') ? `${bucket}/${prefix}` : `${bucket}/${prefix}/`;
}
