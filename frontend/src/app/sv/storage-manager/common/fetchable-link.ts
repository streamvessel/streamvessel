/**
 * An http(s) link, which a connector's `saveFromUrl` may hand to be fetched elsewhere (This PC's
 * disk process); any other link (`blob:`, `data:`) is read by the page. The fetcher checks again.
 */
export function isFetchableLink(url: string | undefined): url is string {
    return !!url && /^https?:\/\//i.test(url);
}

/**
 * What `saveFromUrl` fails with where the link itself was refused (HTTP 401, 403, …) before a
 * byte was written: a link that only works from the page (a cookie, a redirect through the
 * server). The copy then reads the source in the page instead.
 */
export class SourceLinkRefused extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SourceLinkRefused';
    }
}
