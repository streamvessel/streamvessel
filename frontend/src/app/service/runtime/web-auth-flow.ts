import { Observable } from 'rxjs';

/** The user gave the sign-in up, which is no failure to report. */
export class SignInCancelled extends Error {
    constructor() {
        super('The sign-in was cancelled');
        this.name = 'SignInCancelled';
    }
}

export abstract class WebAuthFlow {
    /**
     * The callback URL, under a path the caller's own OAuth authority registered:
     * Google matches Drive's `oauth2` exactly, the server allowlists the bare form.
     */
    abstract getRedirectUri(path?: string): string;
    /**
     * The callback of the next `launch`, for the account's own sign-in. Asked for rather than read,
     * because the desktop app's exists only once something listens on it.
     */
    async prepareRedirectUri(): Promise<string> {
        return this.getRedirectUri();
    }
    /** Delivers the redirect in the zone it was launched from on every target (`inSubscribersZone`). */
    abstract launch(authUrl: string, interactive: boolean): Observable<string>;
    /** Whether `cancel` does anything: not where the user closes the sign-in window instead. */
    readonly cancellable: boolean = false;
    /** Gives up a running `launch`, which then fails with `SignInCancelled`. */
    cancel(): void {
    }
}
