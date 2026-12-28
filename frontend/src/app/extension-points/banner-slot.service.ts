import { Inject, Injectable, DOCUMENT } from '@angular/core';

/** The layout offsets for the one banner in the slot; see styles.scss. */
const BODY_CLASS = 'has-engagement-banner';

/**
 * The single fixed slot below the update banner, which the desktop storage warning and every
 * banner contributed through SHELL_BANNERS share, each claiming it under a name of its own.
 *
 * It exists because a body class is global while the components toggling it are
 * not: each one removing the class on its own empty state wipes the other's, and
 * the banner then renders over an unoffset topbar. Claims are counted, so the
 * class survives until the last banner lets go — the mutual exclusion upstream is
 * what keeps that count at one, not this.
 */
@Injectable({ providedIn: 'root' })
export class BannerSlot {
    private readonly claims = new Set<string>();

    constructor(@Inject(DOCUMENT) private document: Document) {}

    /** Whether any banner is up, which is what decides whether another may ask. */
    get held(): boolean {
        return this.claims.size > 0;
    }

    set(claimant: string, held: boolean): void {
        if (held) {
            this.claims.add(claimant);
        } else {
            this.claims.delete(claimant);
        }
        this.sync();
    }

    private sync(): void {
        this.document.body.classList.toggle(BODY_CLASS, this.claims.size > 0);
    }
}
