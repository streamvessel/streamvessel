import type { MockedObject } from 'vitest';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { GITHUB_DEVICE_CODE_URL, GITHUB_HOSTS, GITHUB_TOKEN_URL, GitHubAuthService } from './github-auth.service';
import { AuthorizationDeclined, DeviceCode, DeviceCodeExpired, GitHubToken } from './github-device-code';
import { HostPermissions } from '../../../../service/runtime/host-permissions';
import { UnsupportedOnTarget } from '../../service/dto/unsupported-on-target';
import { SKIP_RETRY } from '../../../../interceptors/http-context-tokens';
import { environment } from '../../../../../environments/environment';
import { spyObj } from '../../../../../testing/spy-obj';

const CODE_RESPONSE = {
    device_code: 'dev-1',
    user_code: 'WDJB-MJHT',
    verification_uri: 'https://github.com/login/device',
    expires_in: 900,
    interval: 5,
};

describe('GitHubAuthService', () => {

    let service: GitHubAuthService;
    let http: HttpTestingController;
    let permissions: MockedObject<HostPermissions>;
    let saved: any;

    beforeEach(() => {
        // environment.ts is the web build, and the flow refuses there. Karma applies no
        // fileReplacements, so the extension target has to be set by hand.
        const { github, target } = environment;
        saved = { github, target };
        Object.assign(environment, { target: 'extension', github: { clientId: 'test-client', appSlug: 'test-app' } });

        permissions = spyObj<HostPermissions>('HostPermissions', ['contains', 'request']);
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [{ provide: HostPermissions, useValue: permissions }],
        });
        service = TestBed.inject(GitHubAuthService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => {
        Object.assign(environment, saved);
        http.verify();
    });

    /** Drains the device-code request and returns what the caller would hold. */
    function startFlow(over: Partial<typeof CODE_RESPONSE> = {}): DeviceCode {
        let issued: DeviceCode;
        service.startDeviceFlow().subscribe(c => issued = c);
        http.expectOne(GITHUB_DEVICE_CODE_URL).flush({ ...CODE_RESPONSE, ...over });
        return issued;
    }

    /** GitHub answers 200 with an `error` body while the user has not confirmed yet. */
    function answerPoll(body: Record<string, unknown>): void {
        http.expectOne(GITHUB_TOKEN_URL).flush(body);
    }

    describe('startDeviceFlow', () => {

        it('maps what the user has to be shown', () => {
            const code = startFlow();
            expect(code.userCode).toBe('WDJB-MJHT');
            expect(code.verificationUri).toBe('https://github.com/login/device');
            expect(code.deviceCode).toBe('dev-1');
        });

        it('converts GitHub seconds into milliseconds', () => {
            const code = startFlow();
            expect(code.intervalMs).toBe(5000);
            expect(code.expiresInMs).toBe(900_000);
        });

        // GitHub answers form-encoded unless asked otherwise, and the whole service
        // reads JSON. Content-type stays form-encoded so the request is CORS-simple.
        it('asks for JSON', () => {
            service.startDeviceFlow().subscribe();
            const req = http.expectOne(GITHUB_DEVICE_CODE_URL);
            expect(req.request.headers.get('Accept')).toBe('application/json');
            req.flush(CODE_RESPONSE);
        });

        // This endpoint reports refusals as 200 with an error body too. Mapping one as
        // if it were a code shows the user the word "undefined" to type, and seeds the
        // poll loop with NaN, which disables its own expiry guard.
        it('reports a refusal instead of mapping it into a code', () => {
            let failure: Error;
            service.startDeviceFlow().subscribe({ error: e => failure = e });
            http.expectOne(GITHUB_DEVICE_CODE_URL)
                .flush({ error: 'device_flow_disabled', error_description: 'Device flow is not enabled' });
            expect(failure.message).toContain('Device flow is not enabled');
        });

        it('refuses on a target that cannot reach github.com', () => {
            Object.assign(environment, { target: 'web' });
            let failure: Error;
            service.startDeviceFlow().subscribe({ error: e => failure = e });
            expect(failure instanceof UnsupportedOnTarget).toBe(true);
            http.expectNone(GITHUB_DEVICE_CODE_URL);
        });

        it('fails when the build carries no client id', () => {
            (environment as {
                github?: unknown;
            }).github = undefined;
            let failure: Error;
            service.startDeviceFlow().subscribe({ error: e => failure = e });
            expect(failure.message).toContain('not configured');
        });
    });

    describe('awaitAuthorization', () => {

        it('waits the interval before asking at all', fakeAsync(() => {
            service.awaitAuthorization(startFlow()).subscribe();
            http.expectNone(GITHUB_TOKEN_URL);
            tick(5000);
            answerPoll({ access_token: 'gho_1' });
        }));

        it('emits the token once and completes', fakeAsync(() => {
            let token: GitHubToken;
            let done = false;
            service.awaitAuthorization(startFlow())
                .subscribe({ next: t => token = t, complete: () => done = true });
            tick(5000);
            answerPoll({ access_token: 'gho_1' });
            expect(token.accessToken).toBe('gho_1');
            expect(done).toBe(true);
        }));

        // An app whose owner left expiring tokens on issues these. Dropping them here
        // would leave a caller unable to tell an 8-hour token from a lasting one.
        it('carries the expiry and refresh token when the app issues them', fakeAsync(() => {
            let token: GitHubToken;
            service.awaitAuthorization(startFlow()).subscribe(t => token = t);
            tick(5000);
            answerPoll({
                access_token: 'gho_1', expires_in: 28800,
                refresh_token: 'ghr_1', refresh_token_expires_in: 15897600,
            });
            expect(token.expiresInMs).toBe(28_800_000);
            expect(token.refreshToken).toBe('ghr_1');
            expect(token.refreshTokenExpiresInMs).toBe(15_897_600_000);
        }));

        it('leaves the expiry absent when the app issues a lasting token', fakeAsync(() => {
            let token: GitHubToken;
            service.awaitAuthorization(startFlow()).subscribe(t => token = t);
            tick(5000);
            answerPoll({ access_token: 'gho_1' });
            expect(token.expiresInMs).toBeUndefined();
            expect(token.refreshToken).toBeUndefined();
        }));

        it('keeps waiting while the user has not confirmed', fakeAsync(() => {
            let token: GitHubToken;
            service.awaitAuthorization(startFlow()).subscribe(t => token = t);
            tick(5000);
            answerPoll({ error: 'authorization_pending' });
            expect(token).toBeUndefined();
            tick(5000);
            answerPoll({ access_token: 'gho_1' });
            expect(token.accessToken).toBe('gho_1');
        }));

        // Up to 180 requests over a 15-minute window. One blip must not end a sign-in
        // the user is in the middle of completing; the code's own expiry still bounds it.
        it('keeps waiting through a transient network failure', fakeAsync(() => {
            let token: GitHubToken;
            let failure: Error;
            service.awaitAuthorization(startFlow())
                .subscribe({ next: t => token = t, error: e => failure = e });
            tick(5000);
            http.expectOne(GITHUB_TOKEN_URL).flush('', { status: 502, statusText: 'Bad Gateway' });
            expect(failure).toBeUndefined();
            tick(5000);
            answerPoll({ access_token: 'gho_1' });
            expect(token.accessToken).toBe('gho_1');
        }));

        // The whole point of slow_down: GitHub sends a longer interval and polling at
        // the old one earns a second slow_down, then a ban.
        it('adopts the longer interval slow_down carries', fakeAsync(() => {
            service.awaitAuthorization(startFlow()).subscribe();
            tick(5000);
            answerPoll({ error: 'slow_down', interval: 10 });
            tick(5000);
            http.expectNone(GITHUB_TOKEN_URL);
            tick(5000);
            answerPoll({ access_token: 'gho_1' });
        }));

        // RFC 8628 says lengthen the wait on slow_down whether or not a new interval
        // comes with it, so a stripped field must not leave us polling at the old rate.
        it('lengthens the wait even when slow_down carries no interval', fakeAsync(() => {
            service.awaitAuthorization(startFlow()).subscribe();
            tick(5000);
            answerPoll({ error: 'slow_down' });
            tick(5000);
            http.expectNone(GITHUB_TOKEN_URL);
            tick(5000);
            answerPoll({ access_token: 'gho_1' });
        }));

        it('reports a refusal as declined, not as an error to show', fakeAsync(() => {
            let failure: Error;
            service.awaitAuthorization(startFlow()).subscribe({ error: e => failure = e });
            tick(5000);
            answerPoll({ error: 'access_denied' });
            expect(failure instanceof AuthorizationDeclined).toBe(true);
        }));

        it('reports GitHub-side expiry as expired', fakeAsync(() => {
            let failure: Error;
            service.awaitAuthorization(startFlow()).subscribe({ error: e => failure = e });
            tick(5000);
            answerPoll({ error: 'expired_token' });
            expect(failure instanceof DeviceCodeExpired).toBe(true);
        }));

        it('names a reason even when GitHub sends none', fakeAsync(() => {
            let failure: Error;
            service.awaitAuthorization(startFlow()).subscribe({ error: e => failure = e });
            tick(5000);
            answerPoll({ something_else: true });
            expect(failure.message).not.toContain('undefined');
        }));

        // Stopping on our own clock as well means a code that GitHub never answers for
        // does not poll forever.
        it('gives up once the code has outlived its own lifetime', fakeAsync(() => {
            let failure: Error;
            service.awaitAuthorization(startFlow({ expires_in: 10 })).subscribe({ error: e => failure = e });
            tick(5000);
            answerPoll({ error: 'authorization_pending' });
            tick(5000);
            answerPoll({ error: 'authorization_pending' });
            expect(failure instanceof DeviceCodeExpired).toBe(true);
            http.expectNone(GITHUB_TOKEN_URL);
        }));

        // The retry interceptor would re-send a poll, doubling the rate GitHub measures.
        it('opts every poll out of automatic retry', fakeAsync(() => {
            service.awaitAuthorization(startFlow()).subscribe();
            tick(5000);
            const req = http.expectOne(GITHUB_TOKEN_URL);
            expect(req.request.context.get(SKIP_RETRY)).toBe(true);
            req.flush({ access_token: 'gho_1' });
        }));
    });

    describe('requestHostAccess', () => {

        it('asks for the two GitHub origins together', async () => {
            permissions.request.mockResolvedValue(true);
            await expect(service.requestHostAccess()).resolves.toEqual(true);
            expect(permissions.request).toHaveBeenCalledWith(GITHUB_HOSTS);
        });
    });
});
