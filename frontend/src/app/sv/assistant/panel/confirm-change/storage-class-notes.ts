import { extractUrlParts, hostSuffixMatches, inferProviderFromEndpoint } from '@stream-vessel/s3-endpoint-kit';

/** A storage provider whose storage classes the notes below were checked against. */
export type NotedProvider = 'aws' | 'r2' | 'google' | 'scaleway';

/**
 * The provider of a connection's endpoint, only where its host is the provider's own: an empty
 * endpoint is AWS (the only provider that needs none), a custom host or a proxy is none, and the card
 * keeps its general line.
 */
export function notedProviderOf(endpoint: string | null | undefined): NotedProvider | null {
    if (!endpoint?.trim()) return 'aws';
    const host = extractUrlParts(endpoint.trim()).host.toLowerCase();
    if (hostSuffixMatches(host, 'storage.googleapis.com')) return 'google';
    if (hostSuffixMatches(host, 'scw.cloud')) return 'scaleway';
    const provider = inferProviderFromEndpoint(endpoint);
    return provider === 'aws' || provider === 'r2' ? provider : null;
}

/**
 * What a storage class means on one provider, in place of the card's general line. Only pairs
 * checked against the provider's own documentation are here; each has a test naming its source.
 * No prices and no day counts: those change, and the provider says them better.
 */
const NOTES: Readonly<Record<NotedProvider, Readonly<Record<string, string>>>> = {
    aws: {
        GLACIER: 'On AWS, a file in GLACIER must be restored before it opens. AWS charges to restore it, and for a minimum time stored.',
        DEEP_ARCHIVE: 'On AWS, a file in DEEP_ARCHIVE must be restored before it opens. AWS charges to restore it, and for a minimum time stored.',
        STANDARD_IA: 'On AWS, a file in STANDARD_IA opens at once, but AWS charges each time it is read, and for a minimum time stored.',
        ONEZONE_IA: 'On AWS, a file in ONEZONE_IA opens at once, but AWS charges each time it is read, and for a minimum time stored.',
        GLACIER_IR: 'On AWS, a file in GLACIER_IR opens at once, but AWS charges each time it is read, and for a minimum time stored.',
    },
    r2: {
        STANDARD_IA: 'On Cloudflare R2, a file in STANDARD_IA is charged for each time it is read, and for a minimum time stored, '
            + 'even if it is deleted, moved or replaced sooner.',
    },
    // Scaleway's pages say nothing of restore charges or a minimum time stored, so neither is claimed.
    scaleway: {
        GLACIER: 'On Scaleway, a file in GLACIER must be restored before it can be downloaded.',
    },
    google: {
        NEARLINE: 'On Google Cloud Storage, a file in NEARLINE opens at once, but Google charges each time it is read, and for a minimum time stored.',
        COLDLINE: 'On Google Cloud Storage, a file in COLDLINE opens at once, but Google charges each time it is read, and for a minimum time stored.',
        ARCHIVE: 'On Google Cloud Storage, a file in ARCHIVE opens at once, but Google charges each time it is read, and for a minimum time stored.',
    },
};

/** The note for moving files to {@code storageClass} on {@code provider}, or null where none was checked. */
export function storageClassNote(provider: NotedProvider | null, storageClass: string | null | undefined): string | null {
    if (!provider || !storageClass) return null;
    return NOTES[provider][storageClass] ?? null;
}
