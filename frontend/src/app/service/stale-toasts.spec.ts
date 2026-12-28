import type { Mock } from 'vitest';
import { NavigationEnd, NavigationStart } from '@angular/router';
import { MessageService } from 'primeng/api';
import { Subject } from 'rxjs';
import { clearStaleToastsOnNavigation, KEEP_LIFE_MS, StaleToasts, TOAST_GRACE_MS } from './stale-toasts';

describe('clearStaleToastsOnNavigation', () => {
    let events: Subject<unknown>;
    let messages: MessageService;
    let clock: number;
    let clear: Mock;
    let toasts: StaleToasts;

    const end = (url: string) => events.next(new NavigationEnd(1, url, url));

    beforeEach(() => {
        events = new Subject();
        messages = new MessageService();
        clear = vi.spyOn(messages, 'clear');
        clock = 100_000;
        toasts = clearStaleToastsOnNavigation({ events } as any, messages, () => clock);
    });

    it('clears the toasts of the page the user left', () => {
        end('/connections');
        messages.add({ severity: 'success', summary: 'Saved!' });
        clock += TOAST_GRACE_MS + 1;

        end('/s3-explorer?open=c');

        expect(clear).toHaveBeenCalledTimes(1);
    });

    it('keeps a toast raised by the click that navigated', () => {
        end('/connections');
        messages.add({ severity: 'success', summary: 'Saved!' });
        clock += 200;

        end('/s3-explorer');

        expect(clear).not.toHaveBeenCalled();
    });

    // The explorer's folder moves are query-only.
    it('keeps them across a move within the same page', () => {
        end('/s3-explorer?path=a/');
        messages.add({ severity: 'error', summary: 'x' });
        clock += TOAST_GRACE_MS + 1;

        events.next(new NavigationStart(2, '/s3-explorer?path=b/'));
        end('/s3-explorer?path=b/');

        expect(clear).not.toHaveBeenCalled();
    });

    it('keeps a toast raised while the app boots', () => {
        messages.add({ severity: 'info', summary: 'Updated' });
        clock += TOAST_GRACE_MS + 1;

        end('/s3-explorer');

        expect(clear).not.toHaveBeenCalled();
    });

    // A failed CORS setup stays up for as long as uploads may break, wherever the user goes.
    it('keeps the page while a standing warning is open', () => {
        end('/connections');
        messages.add({ severity: 'error', summary: 'CORS failed', life: KEEP_LIFE_MS * 10 });
        clock += TOAST_GRACE_MS + 1;

        end('/s3-explorer');

        expect(clear).not.toHaveBeenCalled();
    });

    it('clears again once the standing warning is closed or over', () => {
        end('/connections');
        const warning = { severity: 'error', summary: 'CORS failed', life: KEEP_LIFE_MS };
        messages.add(warning);
        clock += TOAST_GRACE_MS + 1;
        toasts.closed(warning);

        end('/s3-explorer');
        expect(clear).toHaveBeenCalledTimes(1);

        messages.add(warning);
        clock += KEEP_LIFE_MS + 1;
        end('/connections');
        expect(clear).toHaveBeenCalledTimes(2);
    });

    // preventOpenDuplicates never shows the twin, so the user can only close the first.
    it('lets an open twin of a standing warning go once the warning is closed', () => {
        end('/connections');
        const warning = { severity: 'error', summary: 'CORS failed', life: KEEP_LIFE_MS * 10 };
        messages.add(warning);
        messages.add({ ...warning });
        clock += TOAST_GRACE_MS + 1;
        toasts.closed(warning);

        end('/s3-explorer');

        expect(clear).toHaveBeenCalledTimes(1);
    });
});
