/**
 * The host access a connection dialog was granted, for its opener to give back if the
 * dialog closes without a save.
 *
 * Not a plain array, because a grant can land after the close: Cancel and the X stay
 * live while a permission prompt is open, so a Test or Sign in still awaiting its grant
 * resolves into a dialog that is already gone. Once closed unsaved, a late grant is given
 * back the moment it arrives instead of being recorded where nothing will read it.
 */
export class DialogGrants {
    private origins: string[] = [];
    private state: 'open' | 'saved' | 'unsaved' = 'open';

    constructor(private readonly release: (origins: string[]) => void) {
    }

    add(origins: string[]): void {
        if (this.state === 'unsaved') {
            this.release(origins);
        } else if (this.state === 'open') {
            this.origins.push(...origins);
        }
    }

    /**
     * A save has started. Called by the dialog, not left to the close: Cancel, the X and
     * Escape stay live while the write is in flight, and a close then would give back the
     * host of the connection being saved. A write that then fails keeps the grant, which
     * is the leak this class exists to prevent, but never a revoke.
     */
    keep(): void {
        this.closed(true);
    }

    closed(saved: boolean): void {
        if (this.state !== 'open') return;
        this.state = saved ? 'saved' : 'unsaved';
        if (!saved && this.origins.length) {
            this.release(this.origins);
        }
        this.origins = [];
    }
}
