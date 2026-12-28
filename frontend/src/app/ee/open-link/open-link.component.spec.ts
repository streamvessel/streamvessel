import { vi, type MockedObject } from 'vitest';
import { spyObj } from '../../../testing/spy-obj';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Location } from '@angular/common';
import { ExplorerPanesService } from '../../sv/storage-manager/service/explorer-panes.service';
import { S3StateService } from '../../sv/storage-manager/service/s3-state.service';
import { of } from 'rxjs';
import { OpenLinkComponent } from './open-link.component';
import { FolderOpener, OpenFolderResult } from '../../sv/storage-manager/service/folder-opener.service';
import { AuthService } from '../../service/auth.service';
import { BrandingService } from '../../service/server-config/branding.service';
import { Branding } from '../../service/server-config/branding';
import { OPEN_LINK_SIGN_IN, folderOf, keptLinkUrl, openLinkFailure } from './open-link';
import { ConsoleSignInAttempt } from '../console-sign-in/console-sign-in';
import { FederatedSignIn } from '../../service/federated-sign-in';
import { setProviderName } from '../../service/server-config/provider-name';
import { HttpErrorResponse } from '@angular/common/http';

const ACME: Branding = {
    name: 'Acme Cloud', logoUrl: null, primary: null, accent: null, consoleUrl: 'https://console.acme.example/',
};

const RESOLVE = '/be/api/s3/connections/federated/resolve';
const LINK = '/open?bucket=photos&prefix=%2F2024%2Fmay';

@Component({ template: '' })
class ExplorerStub {
}

describe('OpenLinkComponent', () => {
    let http: HttpTestingController;
    let folders: MockedObject<FolderOpener>;
    let auth: MockedObject<AuthService>;
    let harness: RouterTestingHarness;
    /** The tab's clock, as the sign-in record sees it. */
    let now: number;
    let federated: { available: boolean, signIn: ReturnType<typeof vi.fn> };

    beforeEach(async () => {
        // The tab's sessionStorage.
        const kept = new Map<string, string>();
        now = 1_000_000;
        federated = { available: true, signIn: vi.fn() };
        setProviderName('Acme Cloud');
        const storage = {
            getItem: (key: string) => kept.get(key) ?? null,
            setItem: (key: string, value: string) => void kept.set(key, value),
            removeItem: (key: string) => void kept.delete(key),
        };
        folders = spyObj<FolderOpener>('FolderOpener', ['open']);
        folders.open.mockReturnValue(of<OpenFolderResult>('opened'));
        auth = spyObj<AuthService>('AuthService', ['login', 'saveRequestPath']);
        TestBed.configureTestingModule({
            providers: [
                provideHttpClient(),
                provideHttpClientTesting(),
                provideRouter([
                    { path: 'open', component: OpenLinkComponent },
                    { path: 's3-explorer', component: ExplorerStub },
                ]),
                { provide: AuthService, useValue: auth },
                { provide: BrandingService, useValue: { branding: ACME } },
                { provide: OPEN_LINK_SIGN_IN, useFactory: () => new ConsoleSignInAttempt(storage, () => now, 'open_link') },
                { provide: FederatedSignIn, useFactory: () => federated },
            ],
        });
        TestBed.overrideComponent(OpenLinkComponent, {
            set: { providers: [{ provide: FolderOpener, useFactory: () => folders }] },
        });
        http = TestBed.inject(HttpTestingController);
        harness = await RouterTestingHarness.create();
    });

    afterEach(() => {
        http.verify();
        setProviderName(null);
        keptLinkUrl.clear();
    });

    /** Arrives on the link from elsewhere (the sign-in page, a console), so the page starts anew. */
    async function arrive(url = LINK): Promise<HTMLElement> {
        if (TestBed.inject(Router).url.startsWith('/open')) await harness.navigateByUrl('/s3-explorer');
        await harness.navigateByUrl(url);
        harness.detectChanges();
        return harness.routeNativeElement as HTMLElement;
    }

    function answer(body: object | null, status = 200, sent: object = { bucket: 'photos', prefix: '2024/may/' }): void {
        const request = http.expectOne(RESOLVE);
        expect(request.request.method).toBe('POST');
        expect(request.request.body).toEqual(sent);
        request.flush(body, { status, statusText: String(status) });
        harness.detectChanges();
    }

    function refusal(status: number, errorCode: string, extra: object = {}): object {
        return {
            httpStatus: status, message: 'refused', errorCode,
            fieldErrors: [{ field: 'bucket', errorCode }], ...extra,
        };
    }

    function text(host: HTMLElement, testId: string): string | undefined {
        return host.querySelector(`[data-testid="${testId}"]`)?.textContent?.replace(/\s+/g, ' ').trim();
    }

    function failure(host: HTMLElement): string | null {
        return host.querySelector('[data-testid="open-link"]')!.getAttribute('data-failure');
    }

    it('signed in, resolves the bucket for the link\'s folder and opens it in place of the link', async () => {
        const host = await arrive();
        expect(text(host, 'open-link-title')).toBe('Opening photos…');

        answer({ connectionId: 'conn-1' });

        // The leading slash is dropped: it names another key. The explorer replaces the link in history.
        expect(folders.open).toHaveBeenCalledExactlyOnceWith('conn-1', 'photos', '2024/may/', { replaceUrl: true });
        expect(auth.login).not.toHaveBeenCalled();
    });

    it('opens the bucket\'s root when the link names no folder', async () => {
        await arrive('/open?bucket=photos');
        // The bucket's root: no prefix is sent.
        answer({ connectionId: 'conn-1' }, 200, { bucket: 'photos' });

        expect(folders.open).toHaveBeenCalledExactlyOnceWith('conn-1', 'photos', '', { replaceUrl: true });
    });

    it('reads the link once and erases it', async () => {
        const host = await arrive();
        await harness.fixture.whenStable();
        harness.detectChanges();

        expect(TestBed.inject(Router).url).toBe('/open');
        // The same page, still opening: the erasure neither reloads it nor reads the link again.
        expect(harness.routeNativeElement).toBe(host);
        expect(failure(host)).toBeNull();
        answer({ connectionId: 'conn-1' });
        expect(folders.open).toHaveBeenCalledTimes(1);
    });

    it('asks nothing for a link that names no bucket', async () => {
        const host = await arrive('/open?prefix=a');

        http.expectNone(RESOLVE);
        expect(failure(host)).toBe('invalid-bucket');
        expect(text(host, 'open-link-title')).toBe('This link doesn\'t name a bucket');
    });

    it('says the account did not sign in through the provider (404 NoFederatedConnection)', async () => {
        const host = await arrive();
        answer(refusal(404, 'NoFederatedConnection'), 404);

        expect(failure(host)).toBe('no-federated');
        expect(text(host, 'open-link-title')).toBe('Sign in through Acme Cloud');
        expect(folders.open).not.toHaveBeenCalled();
        expect(host.querySelector('[data-testid="open-link-retry"]')).toBeNull();
    });

    it('says the provider has no such bucket, in its own words too (404 NoSuchBucket)', async () => {
        const host = await arrive();
        answer(refusal(404, 'NoSuchBucket', {
            connectionId: 'conn-1', provider: { status: 404, message: 'The specified bucket does not exist' },
        }), 404);

        expect(failure(host)).toBe('no-such-bucket');
        expect(text(host, 'open-link-title')).toBe('Bucket not found');
        expect(text(host, 'open-link-detail')).toBe('Acme Cloud has no bucket named photos for your account.');
        expect(text(host, 'open-link-provider-message')).toBe('Acme Cloud said: The specified bucket does not exist');
        expect(folders.open).not.toHaveBeenCalled();
    });

    it('says the provider refused access (403 AccessDenied)', async () => {
        const host = await arrive();
        answer(refusal(403, 'AccessDenied', {
            connectionId: 'conn-1', provider: { status: 403, message: 'Access Denied' },
        }), 403);

        expect(failure(host)).toBe('access-denied');
        expect(text(host, 'open-link-title')).toBe('No access to this folder');
        expect(text(host, 'open-link-detail')).toBe('Acme Cloud refused your account access to 2024/may/ in photos.');
        expect(text(host, 'open-link-provider-message')).toBe('Acme Cloud said: Access Denied');
        expect(host.querySelector('[data-testid="open-link-console"]')?.getAttribute('href'))
            .toBe('https://console.acme.example/');
        expect(folders.open).not.toHaveBeenCalled();
    });

    it('tells a server with no such route by its body, not its 404', async () => {
        const host = await arrive();
        answer({ error: 'not_found' }, 404);

        expect(failure(host)).toBe('not-dedicated');
        expect(text(host, 'open-link-title')).toBe('This link doesn\'t work here');
    });

    it('offers to try again while the keys cannot be had (503 FederatedKeysUnavailable)', async () => {
        const host = await arrive();
        answer(refusal(503, 'FederatedKeysUnavailable', { connectionId: 'conn-1' }), 503);

        expect(failure(host)).toBe('keys-unavailable');
        expect(text(host, 'open-link-title')).toBe('Acme Cloud gave no keys for this connection');

        (host.querySelector('[data-testid="open-link-retry"]') as HTMLButtonElement).click();
        harness.detectChanges();
        answer({ connectionId: 'conn-1' });

        expect(folders.open).toHaveBeenCalledExactlyOnceWith('conn-1', 'photos', '2024/may/', { replaceUrl: true });
    });

    it('offers the provider\'s sign-in when it expired (409 FederatedSignInRequired)', async () => {
        const host = await arrive();
        answer(refusal(409, 'FederatedSignInRequired', { connectionId: 'conn-1' }), 409);

        expect(failure(host)).toBe('sign-in-required');
        expect(text(host, 'open-link-title')).toBe('Sign in again');
        // Never the app's own sign-in page: the Stream Vessel session is still there. The provider's
        // sign-in returns through the saved path, so it comes back to the link as it arrived.
        (host.querySelector('[data-testid="open-link-federated-sign-in"]') as HTMLButtonElement).click();
        expect(federated.signIn).toHaveBeenCalledTimes(1);
        expect(auth.saveRequestPath).toHaveBeenCalledExactlyOnceWith(LINK);
        expect(auth.login).not.toHaveBeenCalled();
    });

    it('says the provider removed the access, with no way round it (403 FederatedAccessRevoked)', async () => {
        const host = await arrive();
        answer(refusal(403, 'FederatedAccessRevoked', { connectionId: 'conn-1' }), 403);

        expect(failure(host)).toBe('access-revoked');
        expect(text(host, 'open-link-title')).toBe('Your access was removed');
        expect(host.querySelector('[data-testid="open-link-retry"]')).toBeNull();
        expect(host.querySelector('[data-testid="open-link-federated-sign-in"]')).toBeNull();
    });

    it('says so when the connection is not among the user\'s', async () => {
        folders.open.mockReturnValue(of<OpenFolderResult>('connectionGone'));
        const host = await arrive();
        answer({ connectionId: 'conn-1' });

        expect(failure(host)).toBe('connection-gone');
    });

    it('a 401 sends the user to sign in and back to the link as it arrived, not the erased one', async () => {
        const host = await arrive();
        answer(null, 401);

        expect(auth.login).toHaveBeenCalledExactlyOnceWith(LINK, 'forced');
        expect(text(host, 'open-link-title')).toBe('Signing you in…');
        expect(folders.open).not.toHaveBeenCalled();
    });

    it('a second 401 for the link within the minute stops on an error page instead of going round again', async () => {
        await arrive();
        answer(null, 401);
        expect(auth.login).toHaveBeenCalledTimes(1);

        // Back from the sign-in, still refused: the server says signed in to one check and 401 here.
        now += 5_000;
        const host = await arrive();
        answer(null, 401);

        expect(auth.login).toHaveBeenCalledTimes(1);
        expect(failure(host)).toBe('sign-in-failed');
        expect(text(host, 'open-link-title')).toBe('Sign in didn\'t complete');

        // The button is the user's own choice, so it goes.
        (host.querySelector('[data-testid="open-link-sign-in"]') as HTMLButtonElement).click();
        expect(auth.login).toHaveBeenCalledTimes(2);
        expect(auth.login).toHaveBeenLastCalledWith(LINK, 'forced');
    });

    it('a 401 after the minute, or after the link opened, is a new sign-in', async () => {
        await arrive();
        answer(null, 401);
        now += 61_000;
        await arrive();
        answer(null, 401);
        expect(auth.login).toHaveBeenCalledTimes(2);

        await arrive();
        answer({ connectionId: 'conn-1' });
        await arrive();
        answer(null, 401);
        expect(auth.login).toHaveBeenCalledTimes(3);
    });

    it('a reload of the erased link asks again for what it held', async () => {
        await arrive();
        await harness.fixture.whenStable();
        answer(refusal(503, 'FederatedKeysUnavailable'), 503);

        // What the browser hands back on a reload: the bare address, with the entry's state.
        const state = TestBed.inject(Location).getState();
        await harness.navigateByUrl('/s3-explorer');
        await TestBed.inject(Router).navigateByUrl('/open', { state: state as Record<string, unknown> });
        harness.detectChanges();
        const host = harness.routeNativeElement as HTMLElement;

        expect(text(host, 'open-link-title')).toBe('Opening photos…');
        answer({ connectionId: 'conn-1' });
        expect(folders.open).toHaveBeenCalledExactlyOnceWith('conn-1', 'photos', '2024/may/', { replaceUrl: true });
    });

    it('a signed-out reload, back through sign-in to a new entry, still asks for what the link held', async () => {
        await arrive();
        await harness.fixture.whenStable();
        answer(refusal(503, 'FederatedKeysUnavailable'), 503);

        // The guard saved only the bare address; the new entry has no state.
        const host = await arrive('/open');

        expect(text(host, 'open-link-title')).toBe('Opening photos…');
        answer({ connectionId: 'conn-1' });
        expect(folders.open).toHaveBeenCalledExactlyOnceWith('conn-1', 'photos', '2024/may/', { replaceUrl: true });
        // Opened: the tab forgets the link.
        expect(keptLinkUrl.read()).toBeNull();
    });

    it('a bare /open with nothing kept names no bucket', async () => {
        const host = await arrive('/open');

        http.expectNone(RESOLVE);
        expect(failure(host)).toBe('invalid-bucket');
    });
});

// Without overrideComponent, which recompiles the component and so hid a page compiled OnPush (Angular
// 22's default) that never drew an answer: the real FolderOpener, its dependencies stubbed.
describe('OpenLinkComponent, as compiled', () => {

    it('draws a refusal that arrives after the first render', async () => {
        TestBed.configureTestingModule({
            providers: [
                provideHttpClient(),
                provideHttpClientTesting(),
                provideRouter([{ path: 'open', component: OpenLinkComponent }]),
                { provide: AuthService, useValue: spyObj<AuthService>('AuthService', ['login', 'saveRequestPath']) },
                { provide: BrandingService, useValue: { branding: null } },
                { provide: FederatedSignIn, useValue: { available: false, signIn: vi.fn() } },
                { provide: ExplorerPanesService, useValue: {} },
                { provide: S3StateService, useValue: {} },
            ],
        });
        const harness = await RouterTestingHarness.create();
        await harness.navigateByUrl(LINK);
        const http = TestBed.inject(HttpTestingController);

        http.expectOne(RESOLVE).flush({ errorCode: 'NoFederatedConnection' }, { status: 404, statusText: '404' });
        // A check from the root, which passes by an OnPush view nothing marked dirty.
        harness.detectChanges();

        const host = harness.routeNativeElement as HTMLElement;
        expect(host.querySelector('[data-testid="open-link"]')!.getAttribute('data-failure')).toBe('no-federated');
        keptLinkUrl.clear();
    });
});

describe('open link', () => {

    it('folderOf drops a leading slash and ends the folder with one', () => {
        expect(folderOf(null)).toBe('');
        expect(folderOf('')).toBe('');
        expect(folderOf('/')).toBe('');
        expect(folderOf('//a/b')).toBe('a/b/');
        expect(folderOf('a/b/')).toBe('a/b/');
    });

    // The answers the component tests do not drive through HTTP.
    it('openLinkFailure reads the code before the status, and a provider 403 without a known one as a failure', () => {
        const error = (status: number, body: unknown) => new HttpErrorResponse({ status, error: body });

        expect(openLinkFailure(error(400, { errorCode: 'InvalidBucketName' })).kind).toBe('invalid-bucket');
        // A 404 that is neither coded nor the server's missing route is no reason to blame the install.
        expect(openLinkFailure(error(404, 'Not Found')).kind).toBe('failed');
        expect(openLinkFailure(error(403, {
            message: 'The access key is not valid.', fieldErrors: [{ field: 'bucket', errorCode: 'InvalidAccessKeyId' }],
        }))).toEqual({ kind: 'failed', message: 'The access key is not valid.' });
        // A provider's own AccessDenied on a field error is bad keys, not this user's folder.
        expect(openLinkFailure(error(403, {
            message: 'The storage refused the keys.', fieldErrors: [{ field: 'bucket', errorCode: 'AccessDenied' }],
        }))).toEqual({ kind: 'failed', message: 'The storage refused the keys.' });
        expect(openLinkFailure(error(0, null))).toEqual({ kind: 'failed', message: null });
        expect(openLinkFailure(new Error('x'))).toEqual({ kind: 'failed' });
    });
});
