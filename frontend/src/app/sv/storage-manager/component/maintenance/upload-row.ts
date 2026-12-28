import { ageDays, ageHours, isRecent, isStale } from '../../common/stale-upload';
import { InFlightUploadsService } from '../../service/in-flight-uploads.service';
import { AbortOutcome, MaintenanceReport } from '../../service/maintenance.service';
import { UnfinishedUpload, UnfinishedUploadParts } from '../../service/dto/unfinished-upload';

/** One table row: the upload plus everything the table decides about it. */
export interface UploadRow extends UnfinishedUpload {
    ageDays: number;
    ageHours: number;
    stale: boolean;
    recent: boolean;
    /** This app instance is uploading it right now. Never selectable, never in a bulk set. */
    uploadingNow: boolean;
    /** `key` as the user knows it: scope-relative on a scoped connection. `key` itself stays
     *  absolute because abort and measure send it to S3. Set by the page, not by toRows. */
    displayKey?: string;
    parts?: UnfinishedUploadParts;
    measuring?: boolean;
    measureFailed?: boolean;
    abortFailure?: { status: 'refused' | 'failed'; message: string };
}

export function toRows(report: MaintenanceReport, inFlight: InFlightUploadsService, now: number = Date.now()): UploadRow[] {
    const rows: UploadRow[] = [];
    for (const bucket of report.buckets) {
        if (bucket.status !== 'checked') {
            continue;
        }
        for (const upload of bucket.uploads) {
            rows.push({
                ...upload,
                ageDays: ageDays(upload.initiated, now),
                ageHours: ageHours(upload.initiated, now),
                stale: isStale(upload.initiated, now),
                recent: isRecent(upload.initiated, now),
                uploadingNow: inFlight.has({ connectionId: report.connectionId, rootId: upload.bucket }, upload.uploadId),
            });
        }
    }
    // Oldest first: those are the ones to act on.
    return rows.sort((a, b) => a.initiated.localeCompare(b.initiated));
}

export function applyAbortOutcomes(rows: UploadRow[], outcomes: AbortOutcome[]): UploadRow[] {
    const byId = new Map(outcomes.map(o => [`${o.upload.bucket}/${o.upload.uploadId}`, o]));
    const out: UploadRow[] = [];
    for (const row of rows) {
        const outcome = byId.get(`${row.bucket}/${row.uploadId}`);
        if (!outcome) {
            out.push(row);
        } else if (outcome.status !== 'aborted') {
            out.push({ ...row, abortFailure: { status: outcome.status, message: outcome.message ?? 'Try again' } });
        }
    }
    return out;
}

export function ageLabel(row: UploadRow): string {
    if (row.ageHours < 1) {
        return 'just now';
    }
    if (row.ageDays < 2) {
        return `${row.ageHours} ${row.ageHours === 1 ? 'hour' : 'hours'} ago`;
    }
    return `${row.ageDays} days ago`;
}
