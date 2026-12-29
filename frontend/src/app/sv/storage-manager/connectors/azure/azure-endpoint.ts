import { userFacing } from '../../../../service/user-facing-error';
import { isLocalAddress } from '../../../../utils/local-address';

const ACCOUNT_NAME = /^[a-z0-9]{3,24}$/;
const CONTAINER_NAME = /^(?=.{3,63}$)[a-z0-9]+(-[a-z0-9]+)*$/;
const SYSTEM_CONTAINER = /^\$(root|web|logs)$/;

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
    return CONTAINER_NAME.test(name ?? '') || isSystemContainer(name);
}

export function isSystemContainer(name: string): boolean {
    return SYSTEM_CONTAINER.test(name ?? '');
}

export function defaultEndpoint(accountName: string): string {
    return `https://${(accountName ?? '').trim()}.blob.core.windows.net`;
}

/** Trailing slashes removed: paths are joined onto this. */
export function normaliseEndpoint(url: string): string {
    return (url ?? '').trim().replace(/\/+$/, '');
}

/** Plain http only to a loopback or private address: every request carries the token or a signature. */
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

/** The account name, then the URL's own path. Azurite's path already starts with the account, so there
 *  it is signed twice, as Azurite expects. */
export function signedResourcePath(accountName: string, url: URL): string {
    return `/${accountName}${url.pathname || '/'}`;
}
