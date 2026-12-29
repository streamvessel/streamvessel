import { ConnectorId } from '../connectors/connector-id';
import { schemeFor } from '../connectors/connector-scheme';
import { ConnectionShare } from '../service/dto/connection-share';

/** How every surface names a scope — the list, the dialog's confirmations, the sharing page's
 *  filter — so none of them can drift apart. Kept out of the list component so the pure row
 *  model can call it without importing Angular. */
export function shareScopeLabel(share: Pick<ConnectionShare, 'bucket' | 'keyPrefix'>, connector?: ConnectorId): string {
    if (!share.bucket) return 'Whole connection';
    const place = share.keyPrefix ? `${share.bucket}/${share.keyPrefix}` : share.bucket;
    return schemeFor(connector) + place;
}

/** An invite, not a visitor who added a public link to their account (counted with the link). */
export function isInvite(share: Pick<ConnectionShare, 'publicLinkId'>): boolean {
    return !share.publicLinkId;
}

/**
 * Whether a share reaches the object or folder at `key` in `bucket`: a grant on it, on a folder
 * above it, on its bucket, or on every bucket. Prefixes compare as whole folders, so a grant on
 * `logs/` never reaches `logs2/`.
 */
export function shareReaches(share: Pick<ConnectionShare, 'bucket' | 'keyPrefix'>, bucket: string, key: string): boolean {
    if (!share.bucket) return true;
    if (share.bucket !== bucket) return false;
    const held = share.keyPrefix ?? '';
    if (!held) return true;
    return key.startsWith(held.endsWith('/') ? held : held + '/');
}
