import { userFacing } from '../../../../service/user-facing-error';
import { isLocalAddress } from '../../../../utils/local-address';

/** Azure's own rule: 3 to 24 lowercase letters and digits. */
const ACCOUNT_NAME = /^[a-z0-9]{3,24}$/;
/** 3 to 63 lowercase letters, digits and single hyphens, starting and ending with a letter or
 *  digit; or one of the three containers Azure names itself. */
const CONTAINER_NAME = /^(?=.{3,63}$)[a-z0-9]+(-[a-z0-9]+)*$|^\$(root|web|logs)$/;

/** A Blob endpoint we will not send a SAS token or a SharedKey signature to. */
export class InsecureAzureEndpoint extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'InsecureAzureEndpoint';
        // A record imported from another device reaches the Explorer, not the dialog.
        userFacing(this);
    }
}

export function isAccountName(name: string): boolean {
    return ACCOUNT_NAME.test(name ?? '');
}

export function isContainerName(name: string): boolean {
    return CONTAINER_NAME.test(name ?? '');
}

export function defaultEndpoint(accountName: string): string {
    return `https://${(accountName ?? '').trim()}.blob.core.windows.net`;
}

/** Trailing slashes removed: paths are joined onto this. */
export function normaliseEndpoint(url: string): string {
    return (url ?? '').trim().replace(/\/+$/, '');
}

/** Plain http only to a loopback or private address (Azurite): a SAS token travels in every query
 *  string, and a SharedKey signature in every header. */
export function assertSecureEndpoint(url: string): void {
    let parsed: URL;
    try {
        parsed = new URL(normaliseEndpoint(url));
    } catch {
        throw new InsecureAzureEndpoint('That does not look like a web address.');
    }
    if (parsed.search || parsed.hash) {
        throw new InsecureAzureEndpoint('The endpoint is the Blob service address alone, with no ?query. '
            + 'Paste the SAS token into its own field.');
    }
    if (parsed.protocol === 'https:') return;
    if (parsed.protocol !== 'http:') {
        throw new InsecureAzureEndpoint('A Blob endpoint must start with https:// or http://.');
    }
    if (isLocalAddress(parsed.hostname.toLowerCase())) return;
    throw new InsecureAzureEndpoint(
        'Refusing to send your SAS token or key over plain http. Use https:// — plain http is '
        + 'allowed only to a loopback or private address, as for Azurite.');
}

/** The host grant a connection needs: scheme and host, any port, as WebDAV's. */
export function azureOrigins(endpoint: string): string[] {
    try {
        const { protocol, hostname } = new URL(normaliseEndpoint(endpoint));
        return hostname ? [`${protocol}//${hostname}/*`] : [];
    } catch {
        return [];
    }
}

export function azureHost(endpoint: string): string {
    try {
        return new URL(normaliseEndpoint(endpoint)).hostname;
    } catch {
        return '';
    }
}

export function azureGrantReason(endpoint: string): string {
    return `Stream Vessel needs permission to reach ${azureHost(endpoint)} to read this connection.`;
}

/** The account name, then the URL's own path. Azurite's path already starts with the account, so there
 *  it is signed twice, as Azurite expects. */
export function signedResourcePath(accountName: string, url: URL): string {
    return `/${accountName}${url.pathname || '/'}`;
}
