import type { WelcomeLeaveReason } from '../../../service/analytics.service';
import { WelcomeVisit } from './welcome-visit';

/** A document whose visibility a spec sets, with a window to fire `pagehide` on. */
class FakeDocument extends EventTarget {
    visibilityState: DocumentVisibilityState;
    readonly defaultView = new EventTarget();

    constructor(state: DocumentVisibilityState) {
        super();
        this.visibilityState = state;
    }

    show(state: DocumentVisibilityState): void {
        this.visibilityState = state;
        this.dispatchEvent(new Event('visibilitychange'));
    }

    pageHide(): void {
        this.defaultView.dispatchEvent(new Event('pagehide'));
    }
}

describe('WelcomeVisit', () => {
    let clock: number;
    let leaves: [
        WelcomeLeaveReason,
        number
    ][];
    let opened: DocumentVisibilityState[];

    function start(state: DocumentVisibilityState): {
        doc: FakeDocument;
        visit: WelcomeVisit;
    } {
        const doc = new FakeDocument(state);
        const visit = new WelcomeVisit(doc as unknown as Document, (reason, ms, openedVisible) => {
            leaves.push([reason, ms]);
            opened.push(openedVisible);
        }, () => clock);
        return { doc, visit };
    }

    beforeEach(() => {
        clock = 1000;
        leaves = [];
        opened = [];
    });

    it('reports a switch to another tab as hidden, with the time it was on screen', () => {
        const { doc } = start('visible');

        clock += 4000;
        doc.show('hidden');

        expect(leaves).toEqual([['hidden', 4000]]);
        expect(opened).toEqual(['visible']);
    });

    it('reports a closed tab once, as closed, though hidden follows', () => {
        const { doc } = start('visible');

        clock += 2500;
        doc.pageHide();
        doc.show('hidden');

        expect(leaves).toEqual([['closed', 2500]]);
    });

    it('reports navigating away inside the app, and stops listening', () => {
        const { doc, visit } = start('visible');

        clock += 700;
        visit.end();
        doc.show('hidden');
        doc.pageHide();

        expect(leaves).toEqual([['navigated', 700]]);
    });

    it('does not count time behind another tab, and reports the next leave after coming back', () => {
        const { doc, visit } = start('visible');

        clock += 1000;
        doc.show('hidden');
        clock += 60_000;
        doc.show('visible');
        clock += 500;
        visit.end();

        expect(leaves).toEqual([['hidden', 1000], ['navigated', 1500]]);
    });

    it('counts nothing for a tab opened behind another until it is looked at', () => {
        const { doc } = start('hidden');

        clock += 30_000;
        doc.show('visible');
        clock += 2000;
        doc.pageHide();

        expect(leaves).toEqual([['closed', 2000]]);
        expect(opened).toEqual(['hidden']);
    });

    it('reports a tab closed without ever being looked at', () => {
        const { doc } = start('hidden');

        clock += 30_000;
        doc.pageHide();

        expect(leaves).toEqual([['closed', 0]]);
    });

    describe('whenSeenFor', () => {
        beforeEach(() => { vi.useFakeTimers(); });
        afterEach(() => vi.useRealTimers());

        const wait = (ms: number) => {
            clock += ms;
            vi.advanceTimersByTime(ms);
        };

        it('counts only time on screen, across stretches', () => {
            const { doc, visit } = start('visible');
            const seen = vi.fn();
            visit.whenSeenFor(5000, seen);

            wait(3000);
            doc.show('hidden');
            wait(60_000);
            expect(seen).not.toHaveBeenCalled();
            doc.show('visible');
            wait(1999);
            expect(seen).not.toHaveBeenCalled();
            wait(1);

            expect(seen).toHaveBeenCalledTimes(1);
        });

        it('waits for a tab opened behind another to be looked at', () => {
            const { doc, visit } = start('hidden');
            const seen = vi.fn();
            visit.whenSeenFor(5000, seen);

            wait(60_000);
            expect(seen).not.toHaveBeenCalled();
            doc.show('visible');
            wait(5000);

            expect(seen).toHaveBeenCalledTimes(1);
        });

        it('calls nothing once the page has gone', () => {
            const { visit } = start('visible');
            const seen = vi.fn();
            visit.whenSeenFor(5000, seen);

            wait(1000);
            visit.end();
            wait(10_000);

            expect(seen).not.toHaveBeenCalled();
        });
    });
});
