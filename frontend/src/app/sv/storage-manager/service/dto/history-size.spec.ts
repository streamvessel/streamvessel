import { addHistoryChunk, HISTORY_ATTENTION_BYTES, HistorySize, historyNeedsAttention, seedHistory } from './history-size';

const at = '2026-09-20T12:00:00Z';
const reading = (overrides: Partial<HistorySize> = {}): HistorySize => ({
    bucket: 'b', noncurrentBytes: 0, noncurrentVersions: 0, deleteMarkers: 0, partial: false,
    passes: 1, startedAt: at, measuredAt: at, expiryRule: false, ...overrides,
});

describe('history size', () => {
    it('needs attention only past the threshold with nothing expiring old versions', () => {
        expect(historyNeedsAttention(undefined)).toBe(false);
        expect(historyNeedsAttention(reading({ noncurrentBytes: HISTORY_ATTENTION_BYTES - 1 }))).toBe(false);
        expect(historyNeedsAttention(reading({ noncurrentBytes: HISTORY_ATTENTION_BYTES }))).toBe(true);
        expect(historyNeedsAttention(reading({ noncurrentBytes: HISTORY_ATTENTION_BYTES, expiryRule: true }))).toBe(false);
    });

    it('counts a partial walk too: what it found so far is already past the threshold', () => {
        expect(historyNeedsAttention(reading({ noncurrentBytes: HISTORY_ATTENTION_BYTES * 2, partial: true }))).toBe(true);
    });

    it('adds a chunk to the reading and keeps where it started', () => {
        const first = addHistoryChunk(undefined, 'b', {
            noncurrentBytes: 10, noncurrentVersions: 1, deleteMarkers: 2, entries: 5, next: { keyMarker: 'k', versionIdMarker: 'v' },
        }, at, false, 'docs/');
        const second = addHistoryChunk(first, 'b', { noncurrentBytes: 5, noncurrentVersions: 1, deleteMarkers: 0, entries: 3 },
            '2026-09-20T12:01:00Z', false, 'docs/');

        expect(first).toEqual(expect.objectContaining({ partial: true, resumeFrom: { keyMarker: 'k', versionIdMarker: 'v' }, prefix: 'docs/' }));
        expect(second).toEqual(expect.objectContaining({
            noncurrentBytes: 15, noncurrentVersions: 2, deleteMarkers: 2, partial: false, startedAt: at, measuredAt: '2026-09-20T12:01:00Z',
        }));
        expect(second.resumeFrom).toBeUndefined();
    });

    it('continues only a partial reading, one pass later', () => {
        expect(seedHistory(undefined)).toBeUndefined();
        expect(seedHistory(reading())).toBeUndefined();
        expect(seedHistory(reading({ partial: true, resumeFrom: { keyMarker: 'k' }, passes: 2 }))?.passes).toBe(3);
    });
});
