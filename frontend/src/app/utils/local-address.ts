const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const LOOPBACK_NAMES = new Set(['localhost', '::1', '[::1]']);

/**
 * Whether plain http to this host crosses no public network: loopback, or a private IPv4
 * literal. The host must parse as an ADDRESS: a prefix match on the NAME accepts
 * 10.0.0.5.nip.io and 127.0.0.1.evil.com, which are public and resolve wherever their
 * owner likes.
 */
export function isLocalAddress(host: string): boolean {
    if (LOOPBACK_NAMES.has(host)) return true;
    const octets = V4.exec(host)?.slice(1).map(Number);
    if (!octets || octets.some(o => o > 255)) return false;
    const [a, b] = octets;
    return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}
