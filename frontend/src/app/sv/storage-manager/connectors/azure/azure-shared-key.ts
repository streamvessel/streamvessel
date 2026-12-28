/** The version every request and link names. At least 2020-10-02, which brought `Encoded` names in listings. */
export const AZURE_API_VERSION = '2021-12-02';

/**
 * Azure Storage's SharedKey scheme, signed with WebCrypto:
 * https://learn.microsoft.com/rest/api/storageservices/authorize-with-shared-key
 * Requests send `x-ms-date` and `x-ms-range` in place of Date and Range, so those two lines stay empty.
 * A body of 0 bytes signs an empty Content-Length.
 */
export interface SignableRequest {
    method: string;
    /** Lowercase names. Content-Type must be the one the request really sends. */
    headers: Record<string, string>;
    /** The body's length in bytes, which the browser will send as Content-Length. */
    contentLength: number;
    /** `signedResourcePath`: `/<account>` and the URL's encoded path. */
    resourcePath: string;
    /** The query parameters, decoded, as they go on the URL. */
    query: Record<string, string>;
}

const STANDARD = [
    'content-encoding', 'content-language', 'content-length', 'content-md5', 'content-type', 'date',
    'if-modified-since', 'if-match', 'if-none-match', 'if-unmodified-since', 'range',
];

export function stringToSign(request: SignableRequest): string {
    const headers = request.headers;
    const standard = STANDARD.map(name => {
        if (name === 'content-length') {
            return request.contentLength > 0 ? String(request.contentLength) : '';
        }
        return headers[name] ?? '';
    });
    const canonicalHeaders = Object.keys(headers)
        .filter(name => name.startsWith('x-ms-'))
        .sort()
        .map(name => `${name}:${headers[name].trim()}\n`)
        .join('');
    const canonicalQuery = Object.keys(request.query)
        .map(name => [name.toLowerCase(), request.query[name]] as const)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([name, value]) => `\n${name}:${value}`)
        .join('');
    return [request.method.toUpperCase(), ...standard].join('\n') + '\n'
        + canonicalHeaders + request.resourcePath + canonicalQuery;
}

/** `SharedKey <account>:<signature>`. `accountKey` is the portal's base64 key. */
export async function sharedKeyAuthorization(accountName: string, accountKey: string,
                                             request: SignableRequest): Promise<string> {
    return `SharedKey ${accountName}:${await hmac(accountKey, stringToSign(request))}`;
}

async function hmac(accountKey: string, text: string): Promise<string> {
    const key = await crypto.subtle.importKey(
        'raw', base64ToBytes(accountKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text));
    return bytesToBase64(new Uint8Array(signature));
}

/** One blob anyone may read until `expiresAt`. */
export interface ReadableBlob {
    accountName: string;
    container: string;
    /** The blob's name as it is, not encoded. */
    blob: string;
    expiresAt: Date;
    /** Plain http too: only Azurite and a private address are reached over it. */
    http: boolean;
}

/**
 * The query of a link that reads one blob and does nothing else (a service SAS):
 * https://learn.microsoft.com/rest/api/storageservices/create-service-sas
 * The server signs the same string (`AzureSignatures.blobSas`).
 */
export async function readOnlyBlobSas(accountKey: string, link: ReadableBlob): Promise<Record<string, string>> {
    const permissions = 'r';
    const expiry = link.expiresAt.toISOString().replace(/\.\d{3}Z$/, 'Z');
    const protocol = link.http ? 'https,http' : 'https';
    const text = [
        permissions,
        '', // start
        expiry,
        `/blob/${link.accountName}/${link.container}/${link.blob}`,
        '', // stored access policy
        '', // IP range
        protocol,
        AZURE_API_VERSION,
        'b',
        '', // snapshot
        '', // encryption scope
        '', '', '', '', '', // cache control, disposition, encoding, language, type
    ].join('\n');
    return {
        sv: AZURE_API_VERSION, spr: protocol, se: expiry, sr: 'b', sp: permissions, sig: await hmac(accountKey, text),
    };
}

/** Whether a pasted key is base64 at all: a typo'd key would otherwise fail every request as 403. */
export function isAccountKey(key: string): boolean {
    const trimmed = (key ?? '').trim();
    return /^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) && trimmed.length % 4 === 0;
}

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
    const binary = atob((base64 ?? '').trim());
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
    let binary = '';
    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }
    return btoa(binary);
}
