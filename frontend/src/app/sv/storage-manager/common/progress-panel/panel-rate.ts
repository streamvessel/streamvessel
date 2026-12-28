import { TransferSpeed } from '../transfer-speed';

/**
 * How long a finished row outlives a new batch. Items of one paste, drop or send reach a panel
 * one after another, and one that is skipped settles before the next arrives, so "the panel was
 * idle" alone would clear a batch's own earlier rows. A new action within this of the last one
 * finishing keeps them too, which costs nothing but a longer list.
 */
export const KEEP_SETTLED_MS = 2_000;

/** How much of the newest reading to believe. Low enough that one slow part does not make
 *  the number lurch, high enough that it follows a real change within a few parts. */
const RATE_SMOOTHING = 0.4;

/** A device upload reports only as each part completes, and two concurrent parts finish
 *  milliseconds apart -- a whole part over that gap reads as hundreds of MB/s. */
const RATE_WINDOW_MS = 500;

/** A smoothed count per second, sampled no more often than RATE_WINDOW_MS. */
export class RateMeter {
    perSecond: number | null = null;
    private measured = 0;

    constructor(private measuredAt: number) {
    }

    sample(count: number, at: number): void {
        const elapsed = at - this.measuredAt;
        if (elapsed < RATE_WINDOW_MS) {
            return;
        }
        const sample = (count - this.measured) / (elapsed / 1000);
        this.perSecond = this.perSecond === null
            ? sample : this.perSecond * (1 - RATE_SMOOTHING) + sample * RATE_SMOOTHING;
        this.measuredAt = at;
        this.measured = count;
    }

    /** Samples a count this meter has not seen yet; an unchanged count would read as a stall. */
    catchUp(count: number, at: number): void {
        if (count > this.measured) {
            this.sample(count, at);
        }
    }

    get rounded(): number | null {
        return this.perSecond === null ? null : Math.round(this.perSecond);
    }
}

/** What a whole panel has moved since its current run started. */
export class PanelRate {
    private bytes = 0;
    private objects = 0;
    readonly byteRate: RateMeter;
    readonly objectRate: RateMeter;

    constructor(at: number) {
        this.byteRate = new RateMeter(at);
        this.objectRate = new RateMeter(at);
    }

    count(bytes: number, objects: number, at: number): void {
        this.bytes += bytes;
        this.objects += objects;
        this.byteRate.sample(this.bytes, at);
        this.objectRate.sample(this.objects, at);
    }

    catchUp(at: number): void {
        this.byteRate.catchUp(this.bytes, at);
        this.objectRate.catchUp(this.objects, at);
    }

    /** Bytes once anything has reported them; objects a second otherwise. */
    get inBytes(): boolean {
        return this.bytes > 0;
    }
}

export interface SpeedRow {
    readonly pending: boolean;
    started: boolean;
    loaded: number;
    total: number;
}

/**
 * The panel's pace and what is left, from its rate and its rows. `whole` is false while the
 * total is still a floor (a folder still listing), when no time left can be claimed.
 */
export function panelSpeed(rate: PanelRate | null, rows: SpeedRow[], whole: boolean, at: number): TransferSpeed {
    // Caught up when read as well as sampled when counted: objects the storage copies itself
    // land inside one window, and a rate sampled only on a count keeps whatever it saw first.
    rate?.catchUp(at);
    const inBytes = !!rate?.inBytes;
    const bytesPerSecond = inBytes && rate.byteRate.perSecond > 0 ? rate.byteRate.rounded : null;
    // Kept beside the byte rate: a rename counts no bytes worth showing, only objects.
    const objectsPerSecond = rate && rate.objectRate.perSecond > 0 ? rate.objectRate.perSecond : null;
    if (!whole || (!bytesPerSecond && !objectsPerSecond)) {
        return { bytesPerSecond, objectsPerSecond, secondsLeft: null };
    }
    const pending = rows.filter(row => row.pending);
    let secondsLeft: number | null;
    if (bytesPerSecond) {
        // An object's size is known once it starts; the rest are guessed at the average.
        const sized = rows.filter(row => row.total > 0);
        const average = sized.length ? sized.reduce((sum, row) => sum + row.total, 0) / sized.length : 0;
        const remaining = pending.reduce((sum, row) =>
            sum + (row.started && row.total > 0 ? Math.max(0, row.total - row.loaded) : average), 0);
        secondsLeft = average > 0 ? remaining / bytesPerSecond : null;
    } else {
        secondsLeft = pending.length / objectsPerSecond;
    }
    return { bytesPerSecond, objectsPerSecond, secondsLeft };
}
