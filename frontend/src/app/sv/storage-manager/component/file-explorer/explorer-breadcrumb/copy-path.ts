import { LocationAddress, LocationAddresses } from '../../../connectors/location-addresses';

/** What to copy: the connector's full address, its key, or its root. */
export type CopyChoice = 'full' | 'key' | 'root';

export const COPY_CHOICES: readonly CopyChoice[] = ['full', 'key', 'root'];

/** Storage key for the last choice (never a path). */
export const COPY_CHOICE_KEY = 'breadcrumb_copy_choice';

/** The address for a choice, or the full one where the location has none of that kind. */
export function addressFor(addresses: LocationAddresses, choice: CopyChoice): LocationAddress {
    return addresses[choice] ?? addresses.full;
}

export const PREVIEW_LENGTH = 34;

/**
 * A menu preview cut from the front, so the current folder stays visible:
 * `s3://…/cf-worker/20261021/`. Cuts at a '/' where it can and keeps the scheme,
 * so the full path never looks like the folder key. Display only.
 */
export function previewTail(text: string, max = PREVIEW_LENGTH): string {
    if (text.length <= max) {
        return text;
    }
    const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(text)?.[0] ?? '';
    const tail = text.slice(text.length - (max - 1 - scheme.length));
    const slash = tail.indexOf('/');
    return `${scheme}…${slash > 0 && slash < tail.length - 1 ? tail.slice(slash) : tail}`;
}
