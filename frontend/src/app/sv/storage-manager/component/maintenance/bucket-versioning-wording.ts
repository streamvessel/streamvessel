import { BucketVersioningFacts, BucketVersioningStatus } from '../../service/dto/object-version';

type Severity = 'success' | 'warn' | 'secondary' | 'info';

/** What the card shows as the bucket's state, and the sentence under it. */
export interface VersioningReading {
    label: string;
    severity: Severity;
    detail: string;
}

const BY_STATUS: Record<BucketVersioningStatus, VersioningReading> = {
    ON: { label: 'On', severity: 'success',
        detail: 'Every save and delete keeps the version before it. Open a file\'s Version history from its menu.' },
    SUSPENDED: { label: 'Suspended', severity: 'warn',
        detail: 'New saves and deletes replace the file and keep no copy of the old one. Versions kept before it was suspended are still there.' },
    NEVER_ON: { label: 'Off', severity: 'secondary',
        detail: 'This bucket keeps only the current version of each file.' },
    NOT_SUPPORTED: { label: 'Not supported', severity: 'secondary',
        detail: 'This storage provider has no versioning.' },
    NOT_REPORTED: { label: 'Not reported', severity: 'info',
        detail: 'This storage does not say whether it keeps old versions.' },
};

const UNKNOWN: VersioningReading = { label: 'Unknown', severity: 'info', detail: 'This bucket\'s versioning could not be read.' };

/** The card's reading: the provider's own versioning outranks the status it reports. */
export function versioningReading(status: BucketVersioningStatus | 'UNKNOWN' | undefined,
                                  facts: BucketVersioningFacts | null | undefined): VersioningReading {
    const known = status && status !== 'UNKNOWN' ? BY_STATUS[status] : UNKNOWN;
    if (facts?.managedByProvider && status !== 'NOT_SUPPORTED') {
        return { label: 'Managed by provider', severity: 'info',
            detail: `The storage provider runs versioning for this bucket. It reports it as ${known.label.toLowerCase()}.` };
    }
    return known;
}

/** Whether old versions expire, as the bucket's lifecycle rules say; null where nothing is known or it does not apply. */
export function lifecycleFact(facts: BucketVersioningFacts | null | undefined): string | null {
    if (!facts || facts.status === 'NOT_SUPPORTED' || facts.status === 'NEVER_ON') { return null; }
    switch (facts.oldVersionExpiry) {
        case 'EXPIRES':
            return facts.expireOldVersionsAfterDays
                ? `A lifecycle rule removes old versions ${facts.expireOldVersionsAfterDays} days after they are replaced.`
                : 'A lifecycle rule removes old versions after a while.';
        case 'KEPT_UNTIL_DELETED': return 'No lifecycle rule removes old versions: they are kept, and billed, until someone deletes them.';
        case 'NOT_SUPPORTED': return 'This provider has no lifecycle rules, so old versions are kept until someone deletes them.';
        case 'FAILED': return 'The bucket\'s lifecycle rules could not be read.';
        default: return null;
    }
}

/** Why Turn on and Suspend are not offered, where versioning exists; null where they are, or nothing could be. */
export function unchangeableReason(facts: BucketVersioningFacts | null | undefined): string | null {
    if (!facts || facts.canChange || facts.status === 'NOT_SUPPORTED') { return null; }
    if (facts.managedByProvider) { return 'The provider manages versioning for this bucket, so it is changed there.'; }
    if (facts.objectLock) { return 'Object Lock keeps versioning on: it cannot be suspended.'; }
    if (facts.mfaDelete) { return 'MFA delete is on: changing versioning needs a code from the provider\'s console.'; }
    if (!facts.deletedFiles) { return null; }
    return 'Versioning can\'t be changed from this connection. Change it in the provider\'s console.';
}

/** The confirmation each change asks: what it costs, and that it cannot be fully undone. */
export const SUSPEND_WARNING = 'Suspending makes every later save and delete permanent: the file is replaced and no copy of the old one is kept, '
    + 'with no version kept. Versions kept so far stay, and still take space. Versioning can be turned on '
    + 'again, but never fully turned off.';
