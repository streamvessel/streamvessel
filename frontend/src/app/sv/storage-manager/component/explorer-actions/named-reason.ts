/** Words that keep their capital. Words like GitHub, WebDAV or S3 are kept without listing. */
const PROPER_NOUNS = new Set(['Zoom', 'Webex', 'Drive', 'Google', 'Cloudflare', 'Amazon']);

/**
 * A greyed button's tooltip, led by its name: "Download: select a file or folder first."
 * A greyed button cannot show its usual tooltip, so the name goes here instead.
 */
export function namedReason(label: string, reason: string): string {
    if (!reason) {
        return '';
    }
    return `${label}: ${lowerFirstWord(reason)}`;
}

function lowerFirstWord(reason: string): string {
    const word = reason.match(/^\S+/)?.[0] ?? '';
    const bare = word.replace(/[^\p{L}\p{N}]+$/u, '');
    if (PROPER_NOUNS.has(bare) || /[\p{Lu}\p{N}]/u.test(bare.slice(1))) {
        return reason;
    }
    return reason.charAt(0).toLocaleLowerCase() + reason.slice(1);
}
