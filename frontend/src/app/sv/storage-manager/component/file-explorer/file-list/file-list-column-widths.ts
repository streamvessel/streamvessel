export interface ColumnWidths {
    name: string;
    size: string;
    lastModified: string;
}

export const UTILITY_COLUMN_REM = 3;

/** Phones: Name and the two gutters; Size and Modified ride under the name. */
export const TWO_LINE_WIDTHS: ColumnWidths = {
    name: `calc(100% - ${2 * UTILITY_COLUMN_REM}rem)`,
    size: '0',
    lastModified: '0',
};

/** A floor, because only the rows on screen are measured and later names run longer. */
const MIN_NAME_PX = 240;

/**
 * Floors for Size and Modified, so the two keep one width from folder to folder and a row
 * scrolled in later ("1023.99 kB" under a screen of "4 kB") still fits. Content wider than
 * a floor widens the column. 130 holds the compact date ("Sep 30, 11:59 PM") with its
 * padding.
 */
const MIN_SIZE_PX = 90;
const MIN_MODIFIED_PX = 130;

/**
 * Name gives up room before Size and Modified do, down to this. A pane of two is ~480px at 1280,
 * where an even split cut the date to "Oct 23, 7:5…" beside a Name column with room to spare.
 */
export const MIN_SQUEEZED_NAME_PX = 120;

/** In a pane too narrow even for that, Name keeps half the room left by the utility gutters. */
const MIN_NAME_SHARE = 0.5;

interface Wanted {
    utility: number;
    name: number;
    size: number;
    lastModified: number;
}

function wanted(content: number[]): Wanted | null {
    if (content.length !== 4 || content.some(width => !(width > 0))) {
        return null;
    }
    return {
        utility: Math.round(content[0]),
        name: Math.max(Math.round(content[1]), MIN_NAME_PX),
        // Rounded up: a column a fraction of a pixel narrower than its text ellipsises it.
        size: Math.max(Math.ceil(content[2]), MIN_SIZE_PX),
        lastModified: Math.max(Math.ceil(content[3]), MIN_MODIFIED_PX),
    };
}

/**
 * The table width at which every column holds its content: what a pane beside this one leaves
 * the list. Name's floor is above `MIN_SQUEEZED_NAME_PX`, so at this width `toColumnWidths`
 * cuts none of the three.
 */
export function naturalTableWidth(content: number[]): number | null {
    const w = wanted(content);
    if (!w) {
        return null;
    }
    return (2 * w.utility) + w.name + w.size + w.lastModified;
}

/**
 * Size and Modified within `budget`: the floors first, then what their content wants beyond
 * them, shared in proportion. A shared scale over the whole widths cut one column below its
 * floor whenever the other's content ran past its own.
 */
function fitMetadata(w: Wanted, budget: number): { size: number; lastModified: number } {
    const floors = MIN_SIZE_PX + MIN_MODIFIED_PX;
    if (budget < floors) {
        const scale = budget / floors;
        return { size: Math.floor(MIN_SIZE_PX * scale), lastModified: Math.floor(MIN_MODIFIED_PX * scale) };
    }
    const extraSize = w.size - MIN_SIZE_PX;
    const extraModified = w.lastModified - MIN_MODIFIED_PX;
    const extra = extraSize + extraModified;
    const scale = extra > 0 ? (budget - floors) / extra : 1;
    return {
        size: Math.floor(MIN_SIZE_PX + extraSize * scale),
        lastModified: Math.floor(MIN_MODIFIED_PX + extraModified * scale),
    };
}

/**
 * Turns the four measured **content** widths — in DOM order
 * `[checkbox, name, size, lastModified]` — into declared widths for the three
 * content columns, summing to the whole of `available`.
 *
 * Content widths, not rendered ones: a rendered `<th>` is already stretched. Name takes
 * whatever the metadata columns leave, so the list fills its pane at any width: Size and Modified keep their content until Name
 * is down to `MIN_SQUEEZED_NAME_PX`, and only then shrink, floors last.
 */
export function toColumnWidths(content: number[], available: number): ColumnWidths | null {
    const w = wanted(content);
    if (!w || !(available > 0)) {
        return null;
    }
    const room = Math.max(available - (2 * w.utility), 1);
    const budget = Math.min(w.size + w.lastModified,
        Math.max(room - MIN_SQUEEZED_NAME_PX, room * (1 - MIN_NAME_SHARE)));
    const { size, lastModified } = fitMetadata(w, budget);

    return asShares(size, lastModified, available);
}

/** The columns as shares of `available`, so they keep filling the pane when it changes width. */
function asShares(size: number, lastModified: number, available: number): ColumnWidths {
    // Four decimal places, with Name the remainder: the three always sum to
    // exactly 100, so table-layout: fixed has no shortfall to redistribute.
    const share = (px: number) => Math.round((px / available) * 1e6) / 1e4;
    const sizeShare = share(size);
    const lastModifiedShare = share(lastModified);
    const nameShare = Math.round((100 - sizeShare - lastModifiedShare) * 1e4) / 1e4;
    return {
        // The checkbox and action gutters add 6rem on top of the percentages, so
        // their combined width comes off Name exactly once.
        name: `calc(${nameShare.toFixed(4)}% - ${2 * UTILITY_COLUMN_REM}rem)`,
        size: `${sizeShare.toFixed(4)}%`,
        lastModified: `${lastModifiedShare.toFixed(4)}%`,
    };
}

/** The narrowest a divider drag makes a column. */
const MIN_DRAGGED_PX = 48;

/**
 * The three columns after the divider at the right edge of header `dragged` moved by `delta`
 * pixels, from the rendered widths of all five headers. The table keeps its width: the columns
 * after the divider move with it, and Modified, the last, takes the room freed or gives up the
 * room needed, then Size. Modified's own divider trades with Name. Null where the drag changes nothing.
 */
export function draggedColumnWidths(headers: number[], dragged: number, delta: number): ColumnWidths | null {
    const givers = { 1: [3, 2], 2: [3], 3: [1] }[dragged];
    if (headers.length !== 5 || !givers) {
        return null;
    }
    const widths = [...headers];
    const spare = (column: number) => Math.max(widths[column] - MIN_DRAGGED_PX, 0);
    if (delta < 0) {
        const given = Math.min(-delta, spare(dragged));
        widths[dragged] -= given;
        widths[givers[0]] += given;
    } else {
        let wanted = delta;
        for (const giver of givers) {
            const given = Math.min(wanted, spare(giver));
            widths[giver] -= given;
            widths[dragged] += given;
            wanted -= given;
        }
    }
    return asShares(widths[2], widths[3], widths.reduce((sum, width) => sum + width, 0));
}
