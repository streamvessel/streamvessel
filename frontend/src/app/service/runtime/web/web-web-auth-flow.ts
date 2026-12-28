import { Injectable, NgZone } from '@angular/core';
import { Observable, Subscriber } from 'rxjs';
import { WebAuthFlow } from '../web-auth-flow';
import { inSubscribersZone } from '../../../utils/zone';

const CALLBACK_PATH = '/assets/oauth2-callback.html';
const CHANNEL = 'sv-oauth';
const CLOSED_POLL_MS = 400;
export const CLOSE_GRACE_MS = 1_500;
const SILENT_TIMEOUT_MS = 20_000;
/** DriveAuthService.cancelled() matches these words to report a close as silence. */
const CLOSED = 'The authorization window closed without a result';
/** Deliberately not matched by cancelled(): a blocked popup is a fault, not a choice. */
const BLOCKED = 'The browser blocked the sign-in window';

interface RedirectMessage {
    svOauthRedirect?: string;
}

/** Drive returns state in the fragment, the server in the query. */
function stateOf(url: string): string | null {
    const parsed = new URL(url);
    return new URLSearchParams(parsed.hash.slice(1)).get('state')
        ?? parsed.searchParams.get('state');
}

@Injectable()
export class WebWebAuthFlow extends WebAuthFlow {

    constructor(private zone: NgZone) {
        super();
    }

    getRedirectUri(path = ''): string {
        if (path !== 'oauth2') {
            throw new Error(`No web redirect URI is registered for '${path}'`);
        }
        return window.location.origin + CALLBACK_PATH;
    }

    launch(authUrl: string, interactive: boolean): Observable<string> {
        const state = stateOf(authUrl);
        if (!state) {
            return new Observable(subscriber =>
                subscriber.error(new Error('The authorization URL carries no state')));
        }
        // The pop-up's answer comes over a BroadcastChannel; whether its listener keeps the zone
        // depends on which zone.js patch it goes through, so the result enters the zone here.
        return (interactive ? this.viaPopup(authUrl, state) : this.viaFrame(authUrl, state))
            .pipe(inSubscribersZone(this.zone));
    }

    private viaPopup(authUrl: string, state: string): Observable<string> {
        return new Observable<string>(subscriber => {
            // Per-launch name, or a second launch re-navigates the first popup.
            // Security: the provider's sign-in URL, built by the app; the handle is kept to see the popup close.
            const popup = window.open(authUrl, `sv-oauth-${crypto.randomUUID()}`, // nosec
                                      'width=520,height=640');
            if (!popup) {
                subscriber.error(new Error(BLOCKED));
                return undefined;
            }
            const stopListening = listen(state, subscriber);
            let grace: ReturnType<typeof setTimeout>;
            // A window the user closed fires no event we can hear cross-origin.
            const poll = setInterval(() => {
                if (!popup.closed) {
                    return;
                }
                clearInterval(poll);
                // The callback closes itself the moment it has broadcast, so `closed` can
                // flip before the message lands. Wait for it; a window the user closed
                // sends nothing, so this only delays a real cancellation.
                grace = setTimeout(() => subscriber.error(new Error(CLOSED)), CLOSE_GRACE_MS);
            }, CLOSED_POLL_MS);
            return () => {
                stopListening();
                clearInterval(poll);
                clearTimeout(grace);
                // Usually already closed by the callback itself; calling close() on it
                // anyway trips Chrome's cross-origin-opener-policy report.
                if (!popup.closed) {
                    popup.close();
                }
            };
        });
    }

    private viaFrame(authUrl: string, state: string): Observable<string> {
        return new Observable<string>(subscriber => {
            const frame = document.createElement('iframe');
            frame.style.display = 'none';
            frame.src = authUrl;
            document.body.appendChild(frame);
            const stopListening = listen(state, subscriber);
            // A misconfigured client or redirect URI stops on Google's own 400 page,
            // so without this nothing ever settles and token()'s cache holds it.
            const timer = setTimeout(
                () => subscriber.error(new Error('The silent authorization attempt timed out')),
                SILENT_TIMEOUT_MS);
            return () => {
                stopListening();
                clearTimeout(timer);
                frame.remove();
            };
        });
    }
}

/**
 * BroadcastChannel rather than postMessage: Google's error page sends an enforced
 * cross-origin-opener-policy, which severs window.opener and leaves the callback with
 * nobody to post to. The channel is same-origin by construction, so `state` is what
 * tells two concurrent launches apart.
 */
function listen(state: string, subscriber: Subscriber<string>): () => void {
    const channel = new BroadcastChannel(CHANNEL);
    // Not `onmessage`: zone.js leaves that setter unpatched, so the handler would run outside Angular's zone.
    channel.addEventListener('message', (event: MessageEvent<RedirectMessage>) => {
        const redirectUrl = event.data?.svOauthRedirect;
        if (!redirectUrl || stateOf(redirectUrl) !== state) {
            return;
        }
        subscriber.next(redirectUrl);
        subscriber.complete();
    });
    return () => channel.close();
}
