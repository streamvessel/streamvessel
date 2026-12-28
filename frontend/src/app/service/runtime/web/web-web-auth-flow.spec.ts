import { NgZone } from '@angular/core';
import { firstValueFrom, Subscription } from 'rxjs';
import { CLOSE_GRACE_MS, WebWebAuthFlow } from './web-web-auth-flow';
import { fromInsideZone } from '../testing/outside-zone';

/** Mirrors CLOSED_POLL_MS in the implementation. */
const CLOSED_POLL_MS = 400;
const ORIGIN = window.location.origin;
const REDIRECT = `${ORIGIN}/assets/oauth2-callback.html`;
const STATE = 'state-1';

const authUrl = (state = STATE) => `https://accounts.google.test/auth?state=${state}`;
const redirectUrl = (state = STATE) => `${REDIRECT}#state=${state}&access_token=t1`;

// Not closed here: closing a channel in the same task as the post can drop the
// message before it is dispatched. The callback page has the same constraint.
let senders: BroadcastChannel[] = [];

function postRedirect(url: string): void {
    const channel = new BroadcastChannel('sv-oauth');
    senders.push(channel);
    channel.postMessage({ svOauthRedirect: url });
}

/** For asserting that nothing arrives: BroadcastChannel delivers on a task, so give it one. */
const delivered = () => new Promise(resolve => setTimeout(resolve, 10));

function fakePopup(): any {
    return { closed: false, close: vi.fn() };
}

describe('WebWebAuthFlow', () => {
    let flow: WebWebAuthFlow;
    // Torn down in afterEach: an abandoned launch leaves a poll and a channel open.
    let subs: Subscription[];

    beforeEach(() => {
        flow = new WebWebAuthFlow(new NgZone({}));
        subs = [];
    });

    afterEach(() => {
        subs.forEach(sub => sub.unsubscribe());
        senders.forEach(channel => channel.close());
        senders = [];
        vi.useRealTimers();
    });

    describe('getRedirectUri', () => {

        it('reports the registered callback page', () => {
            expect(flow.getRedirectUri('oauth2')).toBe(REDIRECT);
        });

        it('refuses a path it has no registered URI for', () => {
            expect(() => flow.getRedirectUri()).toThrowError(/no web redirect uri/i);
            expect(() => flow.getRedirectUri('other')).toThrowError(/no web redirect uri/i);
        });
    });

    describe('interactive', () => {

        it('resolves with the redirect URL the callback broadcasts', async () => {
            vi.spyOn(window, 'open').mockReturnValue(fakePopup());
            const result = firstValueFrom(flow.launch(authUrl(), true));
            postRedirect(redirectUrl());

            expect(await result).toBe(redirectUrl());
        });

        // Outside Angular's zone the save that follows never re-renders, and the connect dialog spins forever.
        it('delivers the redirect inside the Angular zone it was launched from', async () => {
            vi.spyOn(window, 'open').mockReturnValue(fakePopup());
            const inAngularZone = new Promise<boolean>(resolve => new NgZone({}).run(() => subs.push(flow.launch(authUrl(), true).subscribe(() => resolve(NgZone.isInAngularZone())))));
            postRedirect(redirectUrl());

            expect(await inAngularZone).toBe(true);
        });

        // The channel is same-origin, so state is the only thing separating two
        // launches in flight at once.
        it('ignores a redirect carrying a different launch state', async () => {
            vi.spyOn(window, 'open').mockReturnValue(fakePopup());
            let result: string;

            subs.push(flow.launch(authUrl('mine'), true).subscribe(url => result = url));
            postRedirect(redirectUrl('someone-else'));
            await delivered();

            expect(result).toBeUndefined();
        });

        // Not the cancellation wording: a blocked popup is a fault the user should
        // hear about, and cancelled() swallows anything it matches.
        it('reports a blocked popup as a fault, not a cancellation', () => {
            vi.spyOn(window, 'open').mockReturnValue(null);
            let error: Error;

            flow.launch(authUrl(), true).subscribe({ error: (err: Error) => error = err });

            expect(error.message).toMatch(/blocked/i);
            expect(error.message).not.toMatch(/closed without a result|did not approve/i);
        });

        // DriveAuthService.cancelled() matches this wording to turn a closed window
        // into silence rather than an error toast.
        it('reports a closed window as a cancellation', () => {
            vi.useFakeTimers();
            const popup = fakePopup();
            vi.spyOn(window, 'open').mockReturnValue(popup);
            let error: Error;

            subs.push(flow.launch(authUrl(), true)
                .subscribe({ error: (err: Error) => error = err }));
            popup.closed = true;
            vi.advanceTimersByTime(CLOSED_POLL_MS);

            // A fixed probe well inside the grace, not CLOSE_GRACE_MS - 1: ticking to the
            // constant's own edge tracks whatever the constant says and would pass even
            // for a grace of zero.
            vi.advanceTimersByTime(100);
            expect(error).toBeUndefined();
            vi.advanceTimersByTime(CLOSE_GRACE_MS);

            expect(error.message).toMatch(/closed without a result/i);
        });

        // The race the grace exists for: the callback closes itself the moment it has
        // broadcast, so the poll can see a closed window with the message still in flight.
        it('takes a redirect that arrives after the window closed', async () => {
            const popup = fakePopup();
            vi.spyOn(window, 'open').mockReturnValue(popup);

            const result = firstValueFrom(flow.launch(authUrl(), true));
            popup.closed = true;
            postRedirect(redirectUrl());

            expect(await result).toBe(redirectUrl());
        });

        // The callback closes itself after broadcasting, so by teardown the window is
        // usually gone; calling close() anyway logs a COOP report on every sign-in.
        it('does not close a window that has already closed itself', async () => {
            const popup = fakePopup();
            popup.closed = true;
            vi.spyOn(window, 'open').mockReturnValue(popup);

            flow.launch(authUrl(), true).subscribe({ error: () => { } }).unsubscribe();

            expect(popup.close).not.toHaveBeenCalled();
        });

        it('stops listening and closes the window when unsubscribed', async () => {
            const popup = fakePopup();
            vi.spyOn(window, 'open').mockReturnValue(popup);
            let result: string;

            flow.launch(authUrl(), true).subscribe(url => result = url).unsubscribe();
            postRedirect(redirectUrl());
            await delivered();

            expect(result).toBeUndefined();
            expect(popup.close).toHaveBeenCalled();
        });
    });

    describe('silent', () => {

        const frame = () => document.querySelector('iframe[src^="https://accounts.google.test/"]');

        it('uses a hidden iframe and never a popup', () => {
            const open = vi.spyOn(window, 'open').mockImplementation(() => undefined);

            const sub = flow.launch(authUrl(), false).subscribe();

            expect(open).not.toHaveBeenCalled();
            expect(frame()).not.toBeNull();
            sub.unsubscribe();
            expect(frame()).toBeNull();
        });

        // Without this the silent path could listen to nothing, always time out, and
        // fall back to a popup on every refresh — which still "works", so nothing else
        // here would notice.
        it('resolves with the redirect URL the frame broadcasts', async () => {
            const result = firstValueFrom(flow.launch(authUrl(), false));
            postRedirect(redirectUrl());

            expect(await result).toBe(redirectUrl());
        });

        it('delivers the redirect inside the Angular zone it was launched from', async () => {
            // Waits for the redirect itself: a BroadcastChannel message has no deadline under load.
            const inZone = new Promise<boolean>(resolve => fromInsideZone(() => subs.push(flow.launch(authUrl(), false).subscribe(() => resolve(NgZone.isInAngularZone())))));
            postRedirect(redirectUrl());

            expect(await inZone).toBe(true);
        });

        // Google renders a 400 page on its own origin when the client or redirect URI is
        // wrong, so nothing reaches the callback.
        it('fails rather than hanging when nothing comes back', () => {
            vi.useFakeTimers();
            let error: Error;

            subs.push(flow.launch(authUrl(), false)
                .subscribe({ error: (err: Error) => error = err }));

            expect(error).toBeUndefined();
            vi.advanceTimersByTime(20_000);

            expect(error.message).toMatch(/timed out/i);
        });
    });
});
