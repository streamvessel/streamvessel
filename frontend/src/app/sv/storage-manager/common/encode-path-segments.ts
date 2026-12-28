/** Percent-encoded per path segment — never `encodeURI`, never a raw path — so a `/`, `#` or `?`
 *  inside one segment cannot be read as a separator or truncate the URL early. Shared by every
 *  connector that builds a URL from a scope-relative key: WebDAV's PUT/GET/MKCOL/DELETE targets
 *  and the S3 exposure probe's object URL. */
export function encodePathSegments(path: string): string {
    return path.split('/').map(encodeURIComponent).join('/');
}
