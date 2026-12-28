import { ConnectorId } from '../connectors/connector-id';
import { rootNoun } from '../connectors/connector-scheme';
import { SignedLink } from '../service/dto/signed-link';

/** Whether a link leads to our server, which fetches the file: an Azure connection with a SAS token. */
export function isRelayedLink(link: string): boolean {
    return /^[^?#]*\/azure\/blob\/[^/?#]+$/.test(link);
}

/** Where a pre-signed link leads, in a sentence or two. `link` is one already made, if any. */
export function aboutLinks(connector: ConnectorId | undefined, link = ''): string {
    if (connector !== 'azure') {
        const root = rootNoun(connector);
        return `Your ${root}'s own address for this file, signed by your ${root}. It does not go through Stream Vessel.`;
    }
    if (!link) { return 'A link to this one file, read-only.'; }
    return isRelayedLink(link)
        ? 'This connection uses a SAS token, which a link must not carry, so this link goes through Stream Vessel. '
            + 'It also ends when the connection is deleted.'
        : 'The file\'s own address in your storage account, signed with the account key. It does not go through Stream Vessel.';
}

/** Said when a link ends sooner than asked: a share's limit, or the end of the SAS token behind it. */
export function shorterThanAsked(signed: Pick<SignedLink, 'expirationMinutes'>): string {
    const minutes = signed.expirationMinutes;
    if (!minutes) { return ''; }
    const [count, unit] = minutes < 120 ? [minutes, 'minute']
        : minutes < 48 * 60 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / (24 * 60)), 'day'];
    return `Expires after ${count} ${unit}${count === 1 ? '' : 's'}, the longest this connection allows.`;
}
