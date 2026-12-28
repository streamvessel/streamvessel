import { ActionOverlayService } from './action-overlay.service';

describe('ActionOverlayService', () => {
    let service: ActionOverlayService;
    beforeEach(() => { service = new ActionOverlayService(); });

    it('starts at 0', () => new Promise<void>(resolve => {
        service.openCount$.subscribe(c => { expect(c).toBe(0); resolve(); });
    }));

    it('markOpen increments, markClosed decrements', () => {
        const seen: number[] = [];
        service.openCount$.subscribe(c => seen.push(c));
        service.markOpen();
        service.markOpen();
        service.markClosed();
        expect(seen).toEqual([0, 1, 2, 1]);
    });

    it('markClosed never goes below 0', () => {
        const seen: number[] = [];
        service.openCount$.subscribe(c => seen.push(c));
        service.markClosed();
        expect(seen).toEqual([0, 0]);
    });
});
