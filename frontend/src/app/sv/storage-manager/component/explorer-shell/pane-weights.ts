/** One side of a dragged boundary: what it measures now, and the share it holds. */
export interface PaneSide {
    width: number;
    weight: number;
}

/**
 * The two shares after dragging their boundary by `dx` pixels.
 *
 * Shares rather than widths so that closing or adding a pane needs no redistribution:
 * the survivors stay proportional and flex renormalises them. The pair's total is
 * held constant, so the panes either side of this boundary do not move.
 */
export function dragWeights(left: PaneSide, right: PaneSide, dx: number, minWidth: number): { left: number; right: number } {
    const total = left.width + right.width;
    const sum = left.weight + right.weight;
    if (!(total > 0) || !(sum > 0)) {
        return { left: left.weight, right: right.weight };
    }
    const lowest = minWidth - left.width;
    const highest = right.width - minWidth;
    // No slack: the row is already scrolling with both panes at their minimum, so a
    // drag has nothing to move. Clamping would invert and rewrite the split instead.
    if (highest < lowest) {
        return { left: left.weight, right: right.weight };
    }
    // Clamped before it is applied, so a drag past the stop leaves the panes at the
    // stop rather than overshooting and snapping back.
    const d = Math.max(lowest, Math.min(highest, dx));
    return {
        left: sum * (left.width + d) / total,
        right: sum * (right.width - d) / total,
    };
}
