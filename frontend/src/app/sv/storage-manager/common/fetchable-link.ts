/**
 * An http(s) link, which a connector's `saveFromUrl` may hand to be fetched elsewhere (This PC's
 * disk process); any other link (`blob:`, `data:`) is read by the page. The fetcher checks again.
 */
export function isFetchableLink(url: string | undefined): url is string {
    return !!url && /^https?:\/\//i.test(url);
}
