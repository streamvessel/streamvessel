import { ObjectVersion } from '../service/dto/object-version';
import { keyHistoryPage, keyTimeline } from './version-timeline';

const at = (iso: string) => `2026-12-21T${iso}Z`;
const version = (versionId: string, lastModified: string, extra: Partial<ObjectVersion> = {}): ObjectVersion =>
    ({ key: 'a.txt', versionId, latest: false, deleteMarker: false, lastModified, ...extra });

describe('keyTimeline', () => {
    it('puts the latest first, then newest first, and a deletion above a version in the same second', () => {
        const versions = [version('v3', at('10:00:20')), version('v2', at('10:00:00.010')), version('v1', at('09:59:00'))];
        const deletions = [version('m2', at('10:00:30'), { deleteMarker: true, latest: true }),
            version('m1', at('10:00:00'), { deleteMarker: true })];

        expect(keyTimeline('a.txt', versions, deletions).map(entry => entry.versionId)).toEqual(['m2', 'v3', 'm1', 'v2', 'v1']);
    });

    it('keeps the storage\'s order for two versions of one second', () => {
        const versions = [version('second', at('10:00:00.900')), version('first', at('10:00:00.100'))];

        expect(keyTimeline('a.txt', versions, []).map(entry => entry.versionId)).toEqual(['second', 'first']);
    });
});

describe('keyHistoryPage', () => {
    it('leaves out a longer key the prefix also matches, and ends the history at it', () => {
        const page = keyHistoryPage('a.txt',
            [version('v1', at('10:00:00'), { latest: true }), version('b1', at('10:00:00'), { key: 'a.txt.bak', latest: true })],
            [], { keyMarker: 'a.txt.bak', versionIdMarker: 'b1' });

        expect(page.versions.map(entry => entry.versionId)).toEqual(['v1']);
        expect(page.next).toBeUndefined();
    });

    it('leads on while the next page is still this key\'s', () => {
        const next = { keyMarker: 'a.txt', versionIdMarker: 'v2' };

        expect(keyHistoryPage('a.txt', [version('v3', at('10:00:00'), { latest: true })], [], next).next).toEqual(next);
    });

    it('ends when the next page starts at another key, though nothing of it is on this page', () => {
        expect(keyHistoryPage('a.txt', [version('v1', at('10:00:00'))], [], { keyMarker: 'b.txt' }).next).toBeUndefined();
    });
});
