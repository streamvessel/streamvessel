/**
 * Shared by the connectors that walk a tree themselves (WebDAV, the disk), so first written for
 * WebDAV, whose measurements below are.
 *
 * Where a paused walk's remaining work waits to be picked up, and the id that names it.
 *
 * The id is opaque to every caller. It identifies the WALK, not a position in it: one id is
 * issued per subscription and every page carries that same id, so producing a page costs
 * nothing at all.
 *
 * That is the whole point. The previous token was the entire unvisited queue, joined and
 * base64-encoded, rebuilt after EVERY collection — quadratic in the number of folders.
 * Measured on a share of 10,000 sibling folders: 10,000 pages, some 4 GB of token text
 * built and discarded, and roughly 11.5 s of main-thread time for a string that, in the
 * ordinary case where nobody pauses, nothing ever reads.
 *
 * **None of this is what brakes a large scan, and it is barely reachable at all.** The one
 * caller that passes a token back is BucketSearchService.continueScan, behind a cost prompt
 * that gates on `scannedCount >= nextPromptAt` where COST_PROMPT_INTERVAL is 200,000,000
 * FILES, while this walk stops at MAX_COLLECTIONS folders — so on a folder-heavy tree the
 * prompt never comes close, and on one with no files at all `scannedCount` does not move.
 * MAX_COLLECTIONS is the only brake here. Weigh that before spending more complexity on
 * this machinery: an earlier revision of this file recorded the fact and a later one
 * deleted it, which is how it came to be reviewed twice.
 *
 * The trade is that a resume point lives in memory rather than in the token, so it does not
 * survive a page reload. Nothing ever relied on that: BucketSearchService holds the token
 * in an in-memory BehaviorSubject and loses it on reload anyway. What the token now buys is
 * strictly better — it follows the queue the walk keeps mutating, so a resume picks up
 * where the walk actually stopped instead of where it was when the page was emitted.
 *
 * NOTE for whoever needs a token to outlive the tab: that is a different feature, and
 * reviving the encoded queue is not the way to build it. Persist the walk's *position*, not
 * its remaining work.
 */

import { userFacing } from '../../../service/user-facing-error';

/**
 * Everything a resumed walk needs, which is more than the queue.
 *
 * `visited` has to travel with it. It is what stops a collection reachable by two routes —
 * a bind mount, or a server reporting one collection under two parents — from being walked
 * twice, and it is what MAX_COLLECTIONS counts. Left behind on a resume, a paused scan
 * re-walks those collections and reports their files a second time (BucketSearchService
 * concatenates pages and de-duplicates nothing), and the symlink brake silently restarts
 * from zero on every resume.
 */
export interface WalkPoint {
    /** The LIVE array the walk shifts and unshifts, not a copy. */
    queue: string[];
    /** The LIVE set the walk adds to. */
    visited: Set<string>;
}

interface HeldPoint extends WalkPoint {
    /** False once the walk behind it has stopped, which is what makes it evictable. */
    running: boolean;
}

export class WalkResumePoints {

    /**
     * How many STOPPED walks are kept. A running one is never evicted — see open().
     *
     * Each held queue can carry MAX_COLLECTIONS ids, so this is a memory bound as much as a
     * policy one. Evicting a stopped point costs that scan its resume, which is an error
     * the caller already knows how to report; evicting a running one would cost a scan that
     * is still going its resume, and would leave it emitting a token that names nothing.
     */
    static readonly MAX_HELD = 4;

    private readonly points = new Map<string, HeldPoint>();
    private serial = 0;

    open(point: WalkPoint): string {
        const id = `w${++this.serial}`;
        this.points.set(id, { ...point, running: true });
        this.evictStopped();
        return id;
    }

    /**
     * The walk stopped without finishing — the subscriber went away.
     *
     * That is how a scan is PAUSED, so the point stays; it just stops being protected from
     * eviction. Without this every abandoned scan would pin a slot forever and four of them
     * would wedge the map: stopScan, the dialog's Refresh, and a cancelled folder copy all
     * end here, and none of them is exotic.
     */
    pause(id: string): void {
        const held = this.points.get(id);
        if (held) {
            held.running = false;
            this.evictStopped();
        }
    }

    /** The walk finished or failed: there is nothing left to resume from. */
    close(id: string): void {
        this.points.delete(id);
    }

    /**
     * Hands the point over and forgets it. One resume per point: the walk that takes it owns
     * the array and the set from then on, and two walks sharing them would consume each
     * other's entries.
     *
     * Throws on an unknown id AND on a queue with nothing left in it, because a walk that
     * starts already drained emits zero pages and COMPLETES — which BucketSearchService
     * reports as a successful search that happens to have missed most of the tree. The id
     * check alone left that hole open from the other side.
     */
    take(id: string): WalkPoint {
        const held = this.points.get(id);
        if (!held || !held.queue.length) {
            throw userFacing(new Error('This scan cannot be resumed; start it again.'));
        }
        this.points.delete(id);
        return { queue: held.queue, visited: held.visited };
    }

    /** Oldest stopped point first; a running one is passed over however old it is. */
    private evictStopped(): void {
        while (this.points.size > WalkResumePoints.MAX_HELD) {
            const stopped = [...this.points.entries()].find(([, held]) => !held.running);
            if (!stopped) {
                return;
            }
            this.points.delete(stopped[0]);
        }
    }
}

/**
 * The walk stops here rather than running until the tab dies.
 *
 * A symlink pointing at an ancestor makes a server report an endlessly deeper path —
 * /a/a/, /a/a/a/ — and every one of those is a DISTINCT key, so a visited set cannot
 * catch it. This also bounds memory on a server that is merely enormous rather than
 * misconfigured: the queue and the visited set both grow with the number of collections
 * seen, and a held resume point holds one of each.
 */
export const MAX_COLLECTIONS = 10_000;

/** A walk stopped at MAX_COLLECTIONS folders. A connector names its own cause (`WebDavWalkTooLarge`). */
export class WalkTooLarge extends Error {
    constructor(readonly limit: number, message = `Stopped after ${limit} folders: there are more folders here than can be scanned at once.`) {
        super(message);
        this.name = 'WalkTooLarge';
        userFacing(this);
    }
}
