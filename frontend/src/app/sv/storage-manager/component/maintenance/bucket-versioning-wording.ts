import { HttpErrorResponse } from '@angular/common/http';
import { BucketVersioningFacts, BucketVersioningStatus } from '../../service/dto/object-version';
import { HistorySize } from '../../service/dto/history-size';
import { formatBytes } from '../../common/format-bytes';
import { summarizeError } from '../../../../service/app-messages.service';
import { isEndpointMissing } from '../../service/maintenance.service';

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

/** The history size as the card reads it: old versions' bytes, how many, and the delete markers. */
export function historyLabel(history: HistorySize): string {
    const bytes = formatBytes(history.noncurrentBytes);
    const versions = history.noncurrentVersions === 1 ? '1 old version' : `${history.noncurrentVersions.toLocaleString('en-US')} old versions`;
    const markers = history.deleteMarkers === 1 ? '1 delete marker' : `${history.deleteMarkers.toLocaleString('en-US')} delete markers`;
    return `${bytes}${history.partial ? ' counted so far' : ''} in ${versions} · ${markers}`;
}

/** Why the walk and the provider's own figure can differ, as the size card says it for files. */
export const HISTORY_GAP_NOTE = 'The Size card counts the files as they are now. Old versions and delete markers are billed too, and '
    + 'CloudWatch\'s figure for the bucket includes them, so it reads higher than the Size card by about this much. '
    + 'A walk counts what it lists while it runs: versions written or expired meanwhile may be missed or counted.';

/** Said beside the reading when the history needs attention. */
export const HISTORY_ATTENTION_NOTE = 'This history is large and keeps growing: expire old versions after a number of days, or delete the ones you no longer need from each file\'s Version history.';

/** The walk's failure, worded: a refusal, a provider without version listings, or a server too old for the walk. */
export function historyFailureMessage(error: unknown): string {
    const status = error instanceof HttpErrorResponse ? error.status : undefined;
    const name = (error as { name?: string } | null)?.name;
    if (status === 403 || name === 'AccessDenied') {
        return 'These keys cannot list the bucket\'s versions (s3:ListBucketVersions).';
    }
    if (status === 501 || name === 'NotImplemented' || name === 'UnsupportedByConnector') {
        return 'This provider cannot list old versions, so their size cannot be counted.';
    }
    if (isEndpointMissing(error)) {
        return 'This server cannot measure history yet.';
    }
    return summarizeError(error, 'The history could not be measured');
}

/** Why the expiry rule was not added, from the server's answer to the change. */
export function expiryFailureMessage(expiry: string | undefined, provider: string | undefined): string {
    if (expiry === 'NOT_SUPPORTED') {
        return 'This provider does not let Stream Vessel add a lifecycle rule: old versions are still kept until deleted.';
    }
    const reason = provider ? ` The provider said: ${provider}` : '';
    return `The rule could not be added: old versions are still kept until deleted.${reason}`;
}

/** The confirmation of adding the expiry rule to a bucket that keeps old versions for ever. */
export const EXPIRY_WARNING = 'A lifecycle rule will remove each old version this many days after it is replaced, for good: '
    + 'it can no longer be restored after that. The files as they are now are never touched, and the bucket\'s other rules are kept.';
