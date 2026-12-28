/** How much of a file is read to decide whether it is text. */
export const SNIFF_BYTES = 8 * 1024;

/** Above this share of undecodable characters a file is not UTF-8 text. */
const INVALID_SHARE = 0.1;

/**
 * Whether the first bytes of a file are binary: any NUL, or more than about a tenth of them
 * undecodable as UTF-8. A multi-byte character cut off at the end of the sample is not counted,
 * because the decoder holds it back (`stream: true`) rather than reporting it.
 */
export function looksBinary(head: Uint8Array): boolean {
    if (head.includes(0)) { return true; }
    return looksBinaryText(new TextDecoder('utf-8').decode(head, { stream: true }));
}

/**
 * The same test on text already decoded, which is what the editor holds when the head could not
 * be read first: a NUL survives decoding as U+0000 and an invalid byte becomes U+FFFD.
 */
export function looksBinaryText(text: string): boolean {
    if (!text) { return false; }
    const sample = text.slice(0, SNIFF_BYTES);
    if (sample.includes('\u0000')) { return true; }
    let invalid = 0;
    for (let i = 0; i < sample.length; i++) {
        if (sample.charCodeAt(i) === 0xfffd) { invalid++; }
    }
    return invalid / sample.length > INVALID_SHARE;
}
