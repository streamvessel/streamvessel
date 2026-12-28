import { revealDelta, visibleBand } from './reveal';

describe('revealDelta', () => {
    const view = { top: 100, bottom: 300 };

    it('is 0 for a row already fully in view', () => {
        expect(revealDelta({ top: 120, bottom: 140 }, view)).toBe(0);
    });

    it('scrolls up by what is hidden above', () => {
        expect(revealDelta({ top: 90, bottom: 110 }, view)).toBe(-10);
    });

    it('scrolls down by what is hidden below', () => {
        expect(revealDelta({ top: 290, bottom: 310 }, view)).toBe(10);
    });
});

describe('visibleBand', () => {
    let container: HTMLElement;

    beforeEach(() => {
        container = document.createElement('div');
        container.style.cssText = 'position: fixed; top: 0; left: 0; height: 200px; width: 200px; overflow: auto;';
        document.body.appendChild(container);
    });

    afterEach(() => container.remove());

    it('is the whole client box without sticky parts', () => {
        expect(visibleBand(container)).toEqual({ top: 0, bottom: 200 });
    });

    // PrimeNG 21 marks the scrolling tbody as frozen too; only the first one is.
    it('starts below a sticky header and a frozen body', () => {
        container.innerHTML = `
            <table style="border-spacing: 0">
                <thead style="position: sticky; top: 0"><tr style="height: 30px"><th>h</th></tr></thead>
                <tbody class="p-datatable-frozen-tbody" style="position: sticky; top: 30px"><tr style="height: 20px"><td>..</td></tr></tbody>
                <tbody class="p-datatable-frozen-tbody"><tr style="height: 400px"><td>x</td></tr></tbody>
            </table>`;
        expect(visibleBand(container).top).toBeCloseTo(50, 0);
    });
});
