import { InFlightUploadsService } from '../../service/in-flight-uploads.service';
import { MaintenanceReport } from '../../service/maintenance.service';
import { ageLabel, applyAbortOutcomes, toRows } from './upload-row';

const NOW = Date.parse('2026-09-20T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW - d * 24 * 3600 * 1000).toISOString();
const hoursAgo = (h: number) => new Date(NOW - h * 3600 * 1000).toISOString();

describe('upload rows', () => {
    const report: MaintenanceReport = {
        connectionId: 'c1', checkedAt: new Date(NOW).toISOString(),
        buckets: [
            { bucket: 'media', status: 'checked', uploads: [
                    { bucket: 'media', key: 'team/old.mp4', uploadId: 'u1', initiated: daysAgo(12) },
                    { bucket: 'media', key: 'team/live.mp4', uploadId: 'u2', initiated: hoursAgo(1) },
                    { bucket: 'media', key: 'team/fresh.mp4', uploadId: 'u3', initiated: hoursAgo(3) },
                ] },
            { bucket: 'logs', status: 'access-denied', message: 'Access denied' },
        ],
    };

    it('flattens checked buckets, oldest first, marking stale, recent and uploading-now', () => {
        const inFlight = new InFlightUploadsService();
        inFlight.add({ connectionId: 'c1', rootId: 'media' }, 'u2');

        const rows = toRows(report, inFlight, NOW);

        expect(rows.map(r => r.uploadId)).toEqual(['u1', 'u3', 'u2']);
        expect(rows[0]).toEqual(expect.objectContaining({ stale: true, recent: false, uploadingNow: false, ageDays: 12 }));
        expect(rows[1]).toEqual(expect.objectContaining({ stale: false, recent: true, uploadingNow: false }));
        expect(rows[2]).toEqual(expect.objectContaining({ uploadingNow: true }));
    });

    it('drops aborted rows and tags the rest with their refusal', () => {
        const rows = toRows(report, new InFlightUploadsService(), NOW);

        const after = applyAbortOutcomes(rows, [
            { upload: rows[0], status: 'aborted' },
            { upload: rows[1], status: 'refused', message: 'Access denied' },
        ]);

        expect(after.map(r => r.uploadId)).toEqual(['u3', 'u2']);
        expect(after[0].abortFailure).toEqual({ status: 'refused', message: 'Access denied' });
        expect(after[1].abortFailure).toBeUndefined();
    });

    it('words an age the way a person would', () => {
        const row = (initiated: string) => toRows({ ...report, buckets: [{ bucket: 'b', status: 'checked', uploads: [{ bucket: 'b', key: 'k', uploadId: 'u', initiated }] }] }, new InFlightUploadsService(), NOW)[0];
        expect(ageLabel(row(hoursAgo(0.5)))).toBe('just now');
        expect(ageLabel(row(hoursAgo(1)))).toBe('1 hour ago');
        expect(ageLabel(row(hoursAgo(26)))).toBe('26 hours ago');
        expect(ageLabel(row(daysAgo(2)))).toBe('2 days ago');
    });
});
