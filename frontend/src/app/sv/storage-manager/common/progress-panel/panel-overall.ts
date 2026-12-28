import { compactBytes, compactBytesOf } from '../format-bytes';
import { TransferSpeed, transferSpeedLabel } from '../transfer-speed';
import { PanelOverall } from './progress-panel.component';

/** The counts a panel's header is worded from. */
export interface CountedOverall extends TransferSpeed {
    /** Written: neither failed nor skipped. */
    completed: number;
    total: number;
    failed: number;
    skipped: number;
    /** By bytes where every size is known, by count otherwise. */
    percentage: number;
    /** The failed share, inside `percentage`. */
    failedPercentage: number;
    /** Bytes written: never a failed or skipped object's. */
    movedBytes: number;
    /** What there is to write, or null where a size is unknown. */
    writeBytes: number | null;
    /** A folder is still being listed, so `total` is only what was found. */
    listing: boolean;
}

export interface OverallWording {
    /** "Copied", "Uploaded". */
    did: string;
    /** The bar's accessible name: "Copy progress". */
    label: string;
    /** "objects" for transfers, "files" for uploads. */
    noun: string;
    /** False where nothing moves bytes, as in a rename. */
    showBytes: boolean;
    /** One object and nothing else: its bytes say more than "0 of 1". */
    single: boolean;
    /** "Copy complete" once nothing is running and nothing failed, else null. */
    complete: string | null;
}

/**
 * The header block in words: "3 of 9 files uploaded, 1 failed", "36 of 60 MB",
 * "2.1 MB/s · about 1 min left". Finished, it drops the "of": "5 of 5 GB" reads as progress.
 */
export function wordOverall(overall: CountedOverall, wording: OverallWording): PanelOverall {
    const extras = [
        overall.skipped ? `${overall.skipped} skipped` : '',
        overall.failed ? `${overall.failed} failed` : '',
    ].filter(Boolean).join(', ');
    const did = wording.did.toLowerCase();
    // What was written, never what settled: a failed object's bytes did not land.
    let bytes = !wording.showBytes ? null : overall.writeBytes && !wording.complete
        ? compactBytesOf(overall.movedBytes, overall.writeBytes)
        : overall.movedBytes > 0 ? `${compactBytes(overall.movedBytes)}${overall.writeBytes ? '' : ` ${did}`}` : null;
    const wholeCount = !!wording.complete && overall.completed === overall.total;
    let lead = wholeCount ? `${overall.total}` : `${overall.completed} of ${overall.total}`;
    const noun = wholeCount && overall.total === 1 ? wording.noun.replace(/s$/, '') : wording.noun;
    let rest = `${noun} ${did}${extras ? `, ${extras}` : ''}`;
    if (overall.listing) {
        // While a folder lists, its total is only what was found: "3 copied · 9 found so far".
        lead = `${overall.completed} ${did}`;
        rest = `· ${overall.total} found so far, still listing`;
    } else if (bytes && overall.writeBytes && wording.single) {
        // One object: "0 of 1 objects copied" says nothing its bytes do not say better. A
        // single object is neither failed nor skipped, so `extras` is empty here.
        lead = `${bytes} ${did}`;
        rest = '';
        bytes = null;
    }
    return {
        percentage: overall.listing ? null : overall.percentage,
        failedPercentage: overall.listing ? 0 : overall.failedPercentage,
        lead,
        rest,
        bytes,
        // Where no bytes move, the pace is objects a second or nothing.
        speed: transferSpeedLabel(wording.showBytes ? overall
            : { bytesPerSecond: null, objectsPerSecond: overall.objectsPerSecond,
                secondsLeft: overall.objectsPerSecond ? overall.secondsLeft : null }),
        label: wording.label,
        complete: wording.complete,
    };
}

/** What a row has written: all of it once done, up to its size while running, none if it
 *  failed or was skipped. A row that reports past its listed size counts its size. */
export function writtenBytes(row: { failed: boolean; skipped?: boolean; complete: boolean; loaded: number; total: number }): number {
    if (row.failed || row.skipped) {
        return 0;
    }
    if (row.complete) {
        return Math.max(row.loaded, row.total);
    }
    return row.total > 0 ? Math.min(row.loaded, row.total) : row.loaded;
}
