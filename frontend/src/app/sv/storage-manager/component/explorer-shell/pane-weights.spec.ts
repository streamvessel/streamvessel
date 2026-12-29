import { dragWeights, toShares, widthsWithNewPane } from './pane-weights';

describe('dragWeights', () => {
    const MIN = 520;

    it('moves width from one pane to its neighbour', () => {
        const next = dragWeights({ width: 1200, weight: 1 }, { width: 1200, weight: 1 }, 200, MIN);

        expect(next.left).toBeCloseTo(7 / 6, 5);
        expect(next.right).toBeCloseTo(5 / 6, 5);
    });

    // The pair's share of the row is fixed; a drag only redistributes within it, so
    // the panes either side of them never move.
    it('keeps the pair total, whatever the drag', () => {
        const next = dragWeights({ width: 700, weight: 2 }, { width: 900, weight: 3 }, -150, MIN);

        expect(next.left + next.right).toBeCloseTo(5, 5);
    });

    it('stops the left pane at the minimum', () => {
        const next = dragWeights({ width: 600, weight: 1 }, { width: 900, weight: 1 }, -400, MIN);

        expect(next.left / (next.left + next.right) * 1500).toBeCloseTo(MIN, 5);
    });

    it('stops the right pane at the minimum', () => {
        const next = dragWeights({ width: 900, weight: 1 }, { width: 600, weight: 1 }, 400, MIN);

        expect(next.right / (next.left + next.right) * 1500).toBeCloseTo(MIN, 5);
    });

    // Enough panes and the row already scrolls with everything at the minimum; there
    // is no slack, so the drag must be inert rather than fight the scroll.
    it('does nothing when both panes are already at the minimum', () => {
        const next = dragWeights({ width: MIN, weight: 1 }, { width: MIN, weight: 1 }, 120, MIN);

        expect(next.left).toBeCloseTo(1, 5);
        expect(next.right).toBeCloseTo(1, 5);
    });

    // A window narrower than two minimums puts both panes under it. The bounds cross
    // there, so a clamp written as max(lower, min(upper, dx)) stops reading dx at all
    // and rewrites the split on the first pixel of any drag, either direction.
    it('does nothing when both panes are already under the minimum', () => {
        const left = { width: 200, weight: 1 };
        const right = { width: 200, weight: 1 };

        const forward = dragWeights(left, right, 1, MIN);
        expect(forward.left).toBeCloseTo(1, 5);
        expect(forward.right).toBeCloseTo(1, 5);

        const back = dragWeights(left, right, -1, MIN);
        expect(back.left).toBeCloseTo(1, 5);
        expect(back.right).toBeCloseTo(1, 5);
    });
});

describe('widthsWithNewPane', () => {
    it('gives the new pane the room beside what the last one shows', () => {
        expect(widthsWithNewPane([1900], 900, 520, 8)).toEqual([900, 992]);
    });

    it('leaves the panes before the last as they are', () => {
        expect(widthsWithNewPane([700, 1500], 800, 520, 8)).toEqual([700, 800, 692]);
    });

    it('never narrows a pane under the minimum', () => {
        expect(widthsWithNewPane([1900], 300, 520, 8)).toEqual([520, 1372]);
    });

    it('answers null where the room holds no pane, or nothing was measured', () => {
        expect(widthsWithNewPane([1400], 900, 520, 8)).toBeNull();
        expect(widthsWithNewPane([1900], 0, 520, 8)).toBeNull();
    });
});

describe('toShares', () => {
    it('keeps the proportions and averages 1', () => {
        expect(toShares([600, 1800])).toEqual([0.5, 1.5]);
    });
});
