/**
 * What the main process takes for a file: the link, which it fetches itself so the body never
 * passes through the renderer, or the bytes of a `blob:` link, which names memory of this page.
 */
export async function bytesOrLink(url: string): Promise<string | Uint8Array> {
    // Security: only this page's own blob: link is read here; the main process fetches the rest.
    return url.startsWith('blob:') ? new Uint8Array(await (await fetch(url)).arrayBuffer()) : url; // nosec
}
