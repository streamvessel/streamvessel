/**
 * Bytes moved so far for one object. Best effort: a transfer that cannot count them — a
 * server-side copy is one call and reports nothing — simply never calls it.
 *
 * Called from wherever the bytes move, which may be outside the Angular zone (see
 * `outsideZone`): whatever redraws on a reading enters the zone itself, and only as often as
 * it means to redraw.
 */
export type BytesMoved = (loaded: number) => void;

/**
 * Turns the multipart pipeline's per-part readings into one running total. A retried part
 * restarts its own count at zero, so each part contributes the most it has reported.
 */
export function countPartBytes(report: BytesMoved): (partNumber: number, loaded: number) => void {
    const written = new Map<number, number>();
    let total = 0;
    return (partNumber, loaded) => {
        const before = written.get(partNumber) ?? 0;
        const best = Math.max(before, loaded);
        written.set(partNumber, best);
        total += best - before;
        report(total);
    };
}
