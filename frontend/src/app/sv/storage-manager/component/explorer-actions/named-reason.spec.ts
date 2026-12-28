import { namedReason } from './named-reason';

describe('namedReason', () => {
    it('leads with the control and lowers the reason into the sentence', () => {
        expect(namedReason('Download', 'Select a file or folder first.'))
            .toBe('Download: select a file or folder first.');
        expect(namedReason('Upload', 'This Zoom connection is read-only.'))
            .toBe('Upload: this Zoom connection is read-only.');
    });

    it('says nothing for a usable control', () => {
        expect(namedReason('Upload', '')).toBe('');
    });

    it('keeps the capital of a name that opens the reason', () => {
        expect(namedReason('Copy', 'GitHub refuses this.')).toBe('Copy: GitHub refuses this.');
        expect(namedReason('Copy', 'Zoom keeps recordings read-only.')).toBe('Copy: Zoom keeps recordings read-only.');
        expect(namedReason('Copy', 'Drive cannot hold this.')).toBe('Copy: Drive cannot hold this.');
        expect(namedReason('Copy', 'S3 refused.')).toBe('Copy: S3 refused.');
        expect(namedReason('Copy', 'WebDAV refused.')).toBe('Copy: WebDAV refused.');
    });
});
