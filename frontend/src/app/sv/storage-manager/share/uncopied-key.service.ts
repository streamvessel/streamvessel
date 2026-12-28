import { Injectable, OnDestroy, inject } from '@angular/core';
import { CanDeactivateFn } from '@angular/router';

/** Something on screen that holds a created key the user has not copied yet: the AI apps panel. */
export interface UncopiedKeyHolder {
    /** Leaving now would lose the key, or cut off the request creating it. */
    readonly guarding: boolean;
    /** Runs `proceed` once the user agrees to lose the key, or `stay` if they keep it. */
    leave(proceed: () => void, stay: () => void, leaving: 'page'): void;
}

/**
 * Whether a created key is on screen and not copied. The Share dialog closes when the page
 * changes, so the routes that host it ask here first (`uncopiedKeyGuard`), and a reload or a
 * closed tab asks the browser's own question.
 */
@Injectable({ providedIn: 'root' })
export class UncopiedKeyService implements OnDestroy {

    private readonly holders = new Set<UncopiedKeyHolder>();

    private readonly beforeUnload = (event: BeforeUnloadEvent): void => {
        if (!this.held) { return; }
        event.preventDefault();
        // Chrome before 119 asks only when returnValue is set.
        event.returnValue = '';
    };

    hold(holder: UncopiedKeyHolder): void {
        if (!this.holders.size) { window.addEventListener('beforeunload', this.beforeUnload); }
        this.holders.add(holder);
    }

    release(holder: UncopiedKeyHolder): void {
        this.holders.delete(holder);
        if (!this.holders.size) { window.removeEventListener('beforeunload', this.beforeUnload); }
    }

    get held(): boolean {
        return [...this.holders].some(holder => holder.guarding);
    }

    /** True to go on to another page; false to stay, once the holder has asked. */
    confirmLeave(): boolean | Promise<boolean> {
        const holder = [...this.holders].find(h => h.guarding);
        if (!holder) { return true; }
        return new Promise(resolve => holder.leave(() => resolve(true), () => resolve(false), 'page'));
    }

    ngOnDestroy(): void {
        window.removeEventListener('beforeunload', this.beforeUnload);
    }
}

/**
 * On the routes that host the Share dialog: a move to another page asks first while a key is
 * uncopied. A query-only move on the same route (the explorer's ?path= and ?open=) runs no
 * deactivate guard, so it never asks. The sign-in page never asks: the app goes there when the
 * session has ended, closing the dialog on its way, and refusing would strand a dead session.
 */
export const uncopiedKeyGuard: CanDeactivateFn<unknown> = (_page, _route, _state, next) =>
    isSignInPage(next?.url) ? true : inject(UncopiedKeyService).confirmLeave();

function isSignInPage(url: string | undefined): boolean {
    return !!url && /^\/login(?:[/?#]|$)/.test(url);
}
