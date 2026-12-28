import { WalkPoint, WalkResumePoints } from './walk-resume-points';
import { permissionMessage } from '../../../service/app-messages.service';

describe('the walk resume points', () => {
    let points: WalkResumePoints;

    beforeEach(() => { points = new WalkResumePoints(); });

    /** A point with a queue and the visited set that has to travel with it. */
    const pointOf = (queue: string[], visited: string[] = []): WalkPoint => ({ queue, visited: new Set(visited) });

    it('hands back the queue the walk left, under the id it opened with', () => {
        const id = points.open(pointOf(['docs/', 'docs/sub/']));

        expect(points.take(id).queue).toEqual(['docs/', 'docs/sub/']);
    });

    /**
     * Without this a resumed scan re-walks every collection reachable by two routes and
     * reports its files twice — BucketSearchService concatenates pages and de-duplicates
     * nothing — and the MAX_COLLECTIONS brake restarts from zero on each resume, so a
     * self-referential symlink can be continued through forever.
     */
    it('carries the visited set as well, because the queue alone is not the walk', () => {
        const id = points.open(pointOf(['b/'], ['a/', 'shared/']));

        expect([...points.take(id).visited]).toEqual(['a/', 'shared/']);
    });

    /**
     * The reason this holds the array rather than a copy of it: the walk shifts and
     * unshifts that same array as it goes, so what a resume picks up is where the walk
     * actually stopped — not where it was when the id was handed out. Copying would
     * re-walk everything consumed since, which is the cost the old base64 token paid.
     */
    it('follows the queue the walk is still mutating', () => {
        const point = pointOf(['a/', 'b/', 'c/']);
        const id = points.open(point);

        point.queue.shift();
        point.queue.unshift('a/child/');
        point.visited.add('a/');

        expect(points.take(id).queue).toEqual(['a/child/', 'b/', 'c/']);
    });

    // One resume per point: the walk that picks it up owns the array from then on, and a
    // second resume sharing it would have the two walks eat each other's entries.
    it('refuses a second resume from the same id', () => {
        const id = points.open(pointOf(['docs/']));
        points.take(id);

        expect(() => points.take(id)).toThrowError(/resumed/i);
    });

    it('refuses an id it never issued', () => {
        expect(() => points.take('w99')).toThrowError(/resumed/i);
    });

    it('refuses one that has been closed, which is what a finished walk does', () => {
        const id = points.open(pointOf(['docs/']));
        points.close(id);

        expect(() => points.take(id)).toThrowError(/resumed/i);
    });

    // The message is the whole value of the error: without the marker the two-pane
    // Explorer replaces it with the fixed "Could not load this folder."
    it('says what to do about it, in words the view will actually show', () => {
        expect(permissionMessage(pointsError(points))).toMatch(/start it again/i);
    });

    it('issues a distinct id per walk, so two scans cannot share a queue', () => {
        expect(points.open(pointOf(['a/']))).not.toEqual(points.open(pointOf(['b/'])));
    });

    /**
     * A walk abandoned and never resumed is the one case nothing closes — that queue IS
     * the resume point, so teardown cannot drop it. The cap is what stops a user who
     * abandons scan after scan from pinning one MAX_COLLECTIONS-sized array each time.
     * Evicting the oldest costs that scan its resume, which is an error it already knows
     * how to report.
     */
    it('holds only the most recent few STOPPED walks, oldest first out', () => {
        const ids = Array.from({ length: WalkResumePoints.MAX_HELD + 1 }, (_, i) => points.open(pointOf([`q${i}/`])));
        ids.forEach(id => points.pause(id));

        expect(() => points.take(ids[0])).toThrowError(/resumed/i);
        expect(points.take(ids[ids.length - 1]).queue).toEqual([`q${ids.length - 1}/`]);
    });

    /**
     * Eviction by open order would throw away the walk most worth keeping. open() is called
     * on EVERY subscription, and the entries that pile up are abandoned scans — stopScan,
     * the dialog's Refresh, a cancelled folder copy — so four of those would evict the one
     * scan still running, which would then go on emitting a token that names nothing and
     * offer the user a Continue that can only fail.
     */
    it('never evicts a walk that is still running', () => {
        const running = points.open(pointOf(['a/']));
        Array.from({ length: WalkResumePoints.MAX_HELD + 2 }, (_, i) => points.pause(points.open(pointOf([`q${i}/`]))));

        expect(points.take(running).queue).toEqual(['a/']);
    });

    /**
     * The other half of the hole take() was written to close. An id it knows, whose queue
     * has nothing left in it, would start a walk that emits zero pages and completes —
     * which BucketSearchService reports as a search that succeeded and found nothing.
     */
    it('refuses a point whose queue has been drained', () => {
        const point = pointOf(['only/']);
        const id = points.open(point);

        point.queue.shift();

        expect(() => points.take(id)).toThrowError(/resumed/i);
    });
});

function pointsError(points: WalkResumePoints): unknown {
    try {
        points.take('nope');
        return null;
    }
    catch (e) {
        return e;
    }
}
