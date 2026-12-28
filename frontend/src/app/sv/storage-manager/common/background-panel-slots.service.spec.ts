import { BackgroundPanelSlotsService, GAP_PX, PANEL_STACK_VAR } from './background-panel-slots.service';

describe('BackgroundPanelSlotsService', () => {
    let service: BackgroundPanelSlotsService;
    const offsets = (slot: number) => {
        const seen: number[] = [];
        service.offsetFor(slot).subscribe(value => seen.push(value));
        return seen;
    };

    beforeEach(() => { service = new BackgroundPanelSlotsService(); });

    it('hands out the lowest free slot', () => {
        expect(service.claim()).toBe(0);
        expect(service.claim()).toBe(1);
    });

    it('reuses a released slot', () => {
        service.claim();
        const second = service.claim();
        service.release(second);

        expect(service.claim()).toBe(second);
    });

    // Slot 0 must never write an inline margin: PrimeNG's positioned-dialog rule
    // sets margin .75rem, and an inline margin-bottom replaces it rather than adding.
    it('leaves the bottom slot at zero offset', () => {
        service.claim();
        service.report(0, 300);

        expect(offsets(0)).toEqual([0]);
    });

    it('offsets a slot by the heights below it', () => {
        service.claim();
        service.claim();
        const seen = offsets(1);
        service.report(0, 300);

        expect(seen[seen.length - 1]).toBe(300 + GAP_PX);
    });

    it('re-emits when a lower panel is released', () => {
        service.claim();
        service.claim();
        service.report(0, 300);
        const seen = offsets(1);

        service.release(0);

        expect(seen[seen.length - 1]).toBe(0);
    });

    // A ResizeObserver callback can land after the panel is gone; a late report for
    // a freed slot would inflate everyone else until that slot is reclaimed.
    it('ignores a report for a slot nobody holds', () => {
        service.claim();
        service.claim();
        service.release(0);
        const seen = offsets(1);

        service.report(0, 500);

        expect(seen[seen.length - 1]).toBe(0);
    });
});

describe('BackgroundPanelSlotsService panel stack', () => {
    const stack = () => document.documentElement.style.getPropertyValue(PANEL_STACK_VAR);

    afterEach(() => document.documentElement.style.removeProperty(PANEL_STACK_VAR));

    // Toasts sit bottom-right too, and one over a panel swallowed the click meant for it.
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));

    it('publishes the height the open panels take, for the toasts to sit above', async () => {
        const service = new BackgroundPanelSlotsService();
        await frame();
        expect(stack()).toBe('0px');

        service.report(service.claim(), 300);
        service.report(service.claim(), 100);
        await frame();
        expect(stack()).toBe(`${400 + 2 * GAP_PX}px`);

        service.release(0);
        service.release(1);
        await frame();
        expect(stack()).toBe('0px');
    });
});
