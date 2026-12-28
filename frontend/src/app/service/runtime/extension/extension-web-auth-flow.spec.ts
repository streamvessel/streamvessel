import type { Mock } from 'vitest';
import { NgZone } from '@angular/core';
import { ExtensionWebAuthFlow } from './extension-web-auth-flow';
import { fromInsideZone, fromOutsideZone } from '../testing/outside-zone';

type LaunchCallback = (redirectUrl?: string) => void;

function respondsWith(redirectUrl?: string, failure?: {
    message: string;
}): (details: unknown, callback: LaunchCallback) => void {
    // Chrome sets lastError only for the callback's duration.
    return (_details, callback) => {
        (chrome as any).runtime.lastError = failure;
        callback(redirectUrl);
        (chrome as any).runtime.lastError = undefined;
    };
}

describe('ExtensionWebAuthFlow', () => {
    let adapter: ExtensionWebAuthFlow;
    let getRedirectURL: Mock;
    let launchWebAuthFlow: Mock;
    let originalIdentity: any;
    let originalRuntime: any;

    beforeEach(() => {
        originalIdentity = (chrome as any).identity;
        originalRuntime = (chrome as any).runtime;
        getRedirectURL = vi.fn().mockImplementation((path: string) => 'https://abc.chromiumapp.org/' + path);
        launchWebAuthFlow = vi.fn().mockImplementation(respondsWith('https://abc.chromiumapp.org/oauth2#access_token=t1'));
        (chrome as any).identity = { getRedirectURL, launchWebAuthFlow };
        (chrome as any).runtime = { lastError: undefined };
        adapter = new ExtensionWebAuthFlow(new NgZone({}));
    });

    afterEach(() => {
        (chrome as any).identity = originalIdentity;
        (chrome as any).runtime = originalRuntime;
    });

    it('getRedirectUri passes the requested path to chrome and returns what it gets', () => {
        expect(adapter.getRedirectUri('oauth2')).toBe('https://abc.chromiumapp.org/oauth2');
        expect(getRedirectURL).toHaveBeenCalledWith('oauth2');

        expect(adapter.getRedirectUri()).toBe('https://abc.chromiumapp.org/');
        expect(getRedirectURL).toHaveBeenCalledWith('');
    });

    it('launch passes the url and interactive flag through and emits the redirect url', () => new Promise<void>((resolve, reject) => {
        adapter.launch('https://accounts.google.test/auth?x=1', false).subscribe({
            next: (url) => {
                expect(vi.mocked(launchWebAuthFlow).mock.lastCall[0])
                    .toEqual({ url: 'https://accounts.google.test/auth?x=1', interactive: false });
                expect(url).toBe('https://abc.chromiumapp.org/oauth2#access_token=t1');
            },
            error: () => reject(new Error('expected next, got error')),
            complete: () => resolve(),
        });
    }));

    it('delivers the redirect inside the Angular zone', () => new Promise<void>(resolve => {
        launchWebAuthFlow.mockImplementation((details: unknown, callback: LaunchCallback) => fromOutsideZone(() => setTimeout(() => respondsWith('https://abc.chromiumapp.org/x')(details, callback))));
        fromInsideZone(() => adapter.launch('https://accounts.google.test/auth', true).subscribe(() => {
            expect(NgZone.isInAngularZone()).toBe(true);
            resolve();
        }));
    }));

    // Opening an auth window is a side effect; building the observable must not do it.
    it('does not launch anything until subscribed', () => {
        adapter.launch('https://accounts.google.test/auth', false);
        expect(launchWebAuthFlow).not.toHaveBeenCalled();
    });

    // A silent attempt with no Google session reports through runtime.lastError.
    it('surfaces a lastError as an error notification', () => new Promise<void>((resolve, reject) => {
        launchWebAuthFlow.mockImplementation(respondsWith(undefined, { message: 'User interaction required.' }));
        adapter.launch('https://accounts.google.test/auth', false).subscribe({
            next: () => reject(new Error('expected error, got next')),
            error: (err: Error) => {
                expect(err.message).toBe('User interaction required.');
                resolve();
            },
        });
    }));

    // The callback overload can hand back nothing with no lastError set.
    it('errors when the flow ends with no redirect url', () => new Promise<void>((resolve, reject) => {
        launchWebAuthFlow.mockImplementation(respondsWith());
        adapter.launch('https://accounts.google.test/auth', true).subscribe({
            next: () => reject(new Error('expected error, got next')),
            error: (err: Error) => {
                expect(err.message).toContain('without a result');
                resolve();
            },
        });
    }));
});
