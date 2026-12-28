import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { Observable, of, throwError } from 'rxjs';
import { DriveAuthService, DRIVE_SCOPE } from './drive-auth.service';
import { DriveDestination, GrantCancelled } from './drive-destination';
import { DriveFile } from './drive-file';
import { WebAuthFlow } from '../../../../service/runtime/web-auth-flow';
import { HostPermissions } from '../../../../service/runtime/host-permissions';
import { environment } from '../../../../../environments/environment';

const REDIRECT = 'https://abc.chromiumapp.org/oauth2';

function stateOf(authUrl: string): string {
    return new URL(authUrl).searchParams.get('state');
}

function tokenRedirect(authUrl: string, over: Record<string, string> = {}): string {
    const params = new URLSearchParams({
        access_token: 't1',
        expires_in: '3599',
        state: stateOf(authUrl),
        ...over,
    });
    return `${REDIRECT}#${params.toString()}`;
}

function errorRedirect(authUrl: string, error: string): string {
    return `${REDIRECT}#error=${error}&state=${stateOf(authUrl)}`;
}

function pickRedirect(authUrl: string, over: Record<string, string> = {}): string {
    const params = new URLSearchParams({
        picked_file_ids: 'folder1',
        access_token: 't1',
        expires_in: '3599',
        scope: DRIVE_SCOPE,
        state: stateOf(authUrl),
        ...over,
    });
    return `${REDIRECT}#${params.toString()}`;
}

const FILE_URL = (id: string) => `https://www.googleapis.com/drive/v3/files/${id}?fields=id,name,size,mimeType&supportsAllDrives=true`;

class FakeWebAuthFlow extends WebAuthFlow {
    calls: {
        url: string;
        interactive: boolean;
    }[] = [];
    responder: (url: string, interactive: boolean) => Observable<string> = (url) => of(tokenRedirect(url));

    // Honours the path, so dropping 'oauth2' at the call site fails here rather
    // than at Google with redirect_uri_mismatch.
    getRedirectUri(path = ''): string {
        return 'https://abc.chromiumapp.org/' + path;
    }

    launch(authUrl: string, interactive: boolean): Observable<string> {
        this.calls.push({ url: authUrl, interactive });
        return this.responder(authUrl, interactive);
    }
}

class FakeHostPermissions extends HostPermissions {
    granted = true;
    requested: string[][] = [];

    async contains(_origins: string[]): Promise<boolean> {
        return this.granted;
    }

    async request(origins: string[]): Promise<boolean> {
        this.requested.push(origins);
        return this.granted;
    }

    /** Drive reaches fixed Google hosts declared in the manifest, so nothing here is
     *  per-connection and there is never anything to give back. */
    async remove(_origins: string[]): Promise<boolean> {
        return false;
    }
}

describe('DriveAuthService', () => {
    let service: DriveAuthService;
    let flow: FakeWebAuthFlow;
    let hostPermissions: FakeHostPermissions;
    let http: HttpTestingController;
    let originalClientId: string;

    beforeEach(() => {
        // Karma compiles environment.ts, so force a value rather than depend on
        // whichever id that file happens to carry.
        originalClientId = environment.google.driveClientId;
        environment.google.driveClientId = 'test-client.apps.googleusercontent.com';
        flow = new FakeWebAuthFlow();
        hostPermissions = new FakeHostPermissions();
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [
                DriveAuthService,
                { provide: WebAuthFlow, useValue: flow },
                { provide: HostPermissions, useValue: hostPermissions },
            ],
        });
        service = TestBed.inject(DriveAuthService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => {
        environment.google.driveClientId = originalClientId;
    });

    it('requests exactly the drive.file scope and nothing wider', () => new Promise<void>(resolve => {
        service.token().subscribe(() => {
            const scope = new URL(flow.calls[0].url).searchParams.get('scope');
            expect(scope).toBe(DRIVE_SCOPE);
            expect(scope).not.toMatch(/auth\/drive$/);
            expect(scope).not.toContain('drive.readonly');
            resolve();
        });
    }));

    // Setting it would return a token carrying every scope the user ever granted,
    // including the login scopes.
    it('never sends include_granted_scopes', () => new Promise<void>(resolve => {
        service.token().subscribe(() => {
            expect(new URL(flow.calls[0].url).searchParams.has('include_granted_scopes')).toBe(false);
            resolve();
        });
    }));

    it('builds an implicit request against the registered redirect uri', () => new Promise<void>(resolve => {
        service.token().subscribe(() => {
            const params = new URL(flow.calls[0].url).searchParams;
            expect(params.get('client_id')).toBe('test-client.apps.googleusercontent.com');
            expect(params.get('redirect_uri')).toBe(REDIRECT);
            expect(params.get('response_type')).toBe('token');
            resolve();
        });
    }));

    it('tries silently first, with prompt=none', () => new Promise<void>(resolve => {
        service.token().subscribe(() => {
            expect(flow.calls.length).toBe(1);
            expect(flow.calls[0].interactive).toBe(false);
            expect(new URL(flow.calls[0].url).searchParams.get('prompt')).toBe('none');
            resolve();
        });
    }));

    it('returns the access token from the fragment', () => new Promise<void>(resolve => {
        service.token().subscribe(token => {
            expect(token).toBe('t1');
            resolve();
        });
    }));

    it('reuses the cached token instead of launching again', () => new Promise<void>(resolve => {
        service.token().subscribe(() => {
            service.token().subscribe(token => {
                expect(token).toBe('t1');
                expect(flow.calls.length).toBe(1);
                resolve();
            });
        });
    }));

    it('invalidate() forces the next call to launch again', () => new Promise<void>(resolve => {
        service.token().subscribe(() => {
            service.invalidate();
            service.token().subscribe(() => {
                expect(flow.calls.length).toBe(2);
                resolve();
            });
        });
    }));

    it('does not reuse a token that is already expired', () => new Promise<void>(resolve => {
        flow.responder = (url) => of(tokenRedirect(url, { expires_in: '0' }));
        service.token().subscribe(() => {
            service.token().subscribe(() => {
                expect(flow.calls.length).toBe(2);
                resolve();
            });
        });
    }));

    // Google answers a failed prompt=none with a redirect carrying an error fragment,
    // not with a rejection.
    it('escalates to interactive exactly once when the silent attempt reports interaction_required', () => new Promise<void>(resolve => {
        flow.responder = (url, interactive) => of(interactive
            ? tokenRedirect(url, { access_token: 't2' })
            : errorRedirect(url, 'interaction_required'));
        service.token().subscribe(token => {
            expect(token).toBe('t2');
            expect(flow.calls.length).toBe(2);
            expect(flow.calls[1].interactive).toBe(true);
            expect(new URL(flow.calls[1].url).searchParams.has('prompt')).toBe(false);
            resolve();
        });
    }));

    // With no Google session at all, chrome rejects instead of redirecting.
    it('escalates to interactive when the silent attempt rejects', () => new Promise<void>(resolve => {
        flow.responder = (url, interactive) => interactive
            ? of(tokenRedirect(url, { access_token: 't3' }))
            : throwError(() => new Error('User interaction required.'));
        service.token().subscribe(token => {
            expect(token).toBe('t3');
            expect(flow.calls.length).toBe(2);
            resolve();
        });
    }));

    it('gives up after the interactive attempt also fails', () => new Promise<void>((resolve, reject) => {
        flow.responder = (url) => of(errorRedirect(url, 'access_denied'));
        service.token().subscribe({
            next: () => reject(new Error('expected error, got a token')),
            error: (err: Error) => {
                expect(err.message).toContain('access_denied');
                expect(flow.calls.length).toBe(2);
                resolve();
            },
        });
    }));

    // PKCE is gone, so state is the only CSRF defence left.
    it('rejects a response whose state does not match the request', () => new Promise<void>((resolve, reject) => {
        flow.responder = (url) => of(tokenRedirect(url, { state: 'not-the-one' }));
        service.token().subscribe({
            next: () => reject(new Error('expected error, got a token')),
            error: (err: Error) => {
                expect(err.message).toContain('state');
                resolve();
            },
        });
    }));

    // The token is in the fragment. Reading the query string would find nothing.
    it('ignores an access_token placed in the query string', () => new Promise<void>((resolve, reject) => {
        flow.responder = (url) => of(`${REDIRECT}?access_token=fromquery#state=${stateOf(url)}`);
        service.token().subscribe({
            next: () => reject(new Error('expected error, got a token')),
            error: (err: Error) => {
                expect(err.message).toContain('no access token');
                resolve();
            },
        });
    }));

    // Granular consent lets a user continue without ticking the Drive box. Caching that
    // token would strand every later call on a 403 until it expired.
    it('rejects a token granted without the drive scope', () => new Promise<void>((resolve, reject) => {
        flow.responder = (url) => of(tokenRedirect(url, { scope: 'openid' }));
        service.token().subscribe({
            next: () => reject(new Error('expected error, got a token')),
            error: (err: Error) => {
                expect(err.message).toContain('did not grant Drive access');
                resolve();
            },
        });
    }));

    it('accepts a token whose granted scope is the drive scope', () => new Promise<void>(resolve => {
        flow.responder = (url) => of(tokenRedirect(url, { scope: DRIVE_SCOPE }));
        service.token().subscribe(token => {
            expect(token).toBe('t1');
            resolve();
        });
    }));

    // A zero-scope grant is exactly what the check is for, and an empty string is
    // falsy — testing only for presence would let it through.
    it('rejects a token whose granted scope is empty', () => new Promise<void>((resolve, reject) => {
        flow.responder = (url) => of(tokenRedirect(url, { scope: '' }));
        service.token().subscribe({
            next: () => reject(new Error('expected error, got a token')),
            error: (err: Error) => {
                expect(err.message).toContain('did not grant Drive access');
                resolve();
            },
        });
    }));

    it('launches nothing until something subscribes', () => {
        service.token();
        expect(flow.calls.length).toBe(0);
    });

    it('reports a throwing redirect uri as an error notification', () => new Promise<void>((resolve, reject) => {
        vi.spyOn(flow, 'getRedirectUri').mockImplementation(() => {
            throw new Error('not available on this target');
        });
        service.token().subscribe({
            next: () => reject(new Error('expected error, got a token')),
            error: (err: Error) => {
                expect(err.message).toContain('not available');
                resolve();
            },
        });
    }));

    it('refuses to build a request when the build has no drive client id', () => new Promise<void>((resolve, reject) => {
        environment.google.driveClientId = '';
        service.token().subscribe({
            next: () => reject(new Error('expected error, got a token')),
            error: (err: Error) => {
                expect(err.message).toContain('not configured');
                expect(flow.calls.length).toBe(0);
                resolve();
            },
        });
    }));

    // The host-permission request resolves on a microtask, so every test here has to
    // drain it before the Drive call is on the wire.
    describe('pickDestinations', () => {

        beforeEach(() => {
            flow.responder = (url) => of(pickRedirect(url));
        });

        it('asks Google to run its own picker, over folders only', () => {
            service.pickDestinations().subscribe();

            const params = new URL(flow.calls[0].url).searchParams;
            expect(params.get('trigger_onepick')).toBe('true');
            expect(params.get('allow_folder_selection')).toBe('true');
            expect(params.get('allow_multiple')).toBe('true');
            expect(params.get('mimetypes')).toBe('application/vnd.google-apps.folder');
            http.expectOne(FILE_URL('folder1')).flush({ id: 'folder1', name: 'Backups' });
        });

        // Measured 2026-09-05: without prompt=consent Google reuses the existing grant
        // silently and returns a token with no picker at all.
        it('sends prompt=consent, which is what makes the picker appear', () => {
            service.pickDestinations().subscribe();

            expect(new URL(flow.calls[0].url).searchParams.get('prompt')).toBe('consent');
            http.expectOne(FILE_URL('folder1')).flush({ id: 'folder1', name: 'Backups' });
        });

        it('names each picked folder from the fragment', () => {
            let picked: DriveDestination[];
            service.pickDestinations().subscribe(p => picked = p);

            http.expectOne(FILE_URL('folder1')).flush({ id: 'folder1', name: 'Backups' });

            expect(picked).toEqual([{ id: 'folder1', name: 'Backups' }]);
        });

        it('splits a multi-folder pick', () => {
            flow.responder = (url) => of(pickRedirect(url, { picked_file_ids: 'a, b' }));
            let picked: DriveDestination[];
            service.pickDestinations().subscribe(p => picked = p);

            http.expectOne(FILE_URL('a')).flush({ id: 'a', name: 'One' });
            http.expectOne(FILE_URL('b')).flush({ id: 'b', name: 'Two' });

            expect(picked.map(p => p.name)).toEqual(['One', 'Two']);
        });

        it('reports a declined consent as a cancellation, not a failure', () => {
            flow.responder = (url) => of(errorRedirect(url, 'access_denied'));
            let error: Error;
            service.pickDestinations().subscribe({ error: (err: Error) => error = err });

            expect(error instanceof GrantCancelled).toBe(true);
            http.expectNone(() => true);
        });

        // Widening access_denied into "any error is a cancel" would swallow this one.
        it('reports a policy refusal as a real failure', () => {
            flow.responder = (url) => of(errorRedirect(url, 'admin_policy_enforced'));
            let error: Error;
            service.pickDestinations().subscribe({ error: (err: Error) => error = err });

            expect(error instanceof GrantCancelled).toBe(false);
            expect(error.message).toContain('admin_policy_enforced');
        });

        // chrome.identity reports a closed window only through lastError's message.
        it('reads a closed window as a cancellation and anything else as a failure', () => {
            flow.responder = () => throwError(() => new Error('The user did not approve access.'));
            let closed: Error;
            service.pickDestinations().subscribe({ error: (err: Error) => closed = err });
            expect(closed instanceof GrantCancelled).toBe(true);

            flow.responder = () => throwError(() => new Error('Network unreachable'));
            let broken: Error;
            service.pickDestinations().subscribe({ error: (err: Error) => broken = err });
            expect(broken instanceof GrantCancelled).toBe(false);
        });

        it('refuses a response carrying neither a selection nor an error', () => {
            flow.responder = (url) => of(pickRedirect(url, { picked_file_ids: '' }));
            let error: Error;
            service.pickDestinations().subscribe({ error: (err: Error) => error = err });

            expect(error.message).toContain('no selection');
            http.expectNone(() => true);
        });

        // Caching a token without drive.file would strand every later call on a 403.
        it('refuses to adopt a token that did not come back with drive access', () => {
            flow.responder = (url) => of(pickRedirect(url, { scope: 'openid email' }));
            let error: Error;
            service.pickDestinations().subscribe({ error: (err: Error) => error = err });

            expect(error.message).toContain('Drive access');
            http.expectNone(() => true);
        });

        it('adopts the token the picker returned rather than opening a second window', () => {
            service.pickDestinations().subscribe();
            http.expectOne(FILE_URL('folder1')).flush({ id: 'folder1', name: 'Backups' });

            expect(flow.calls.length).toBe(1);
        });

        // The folder lookup runs before any upload, so it is the call that meets a token
        // revoked early — and the only chance to drop it before an hour of failures.
        it('drops the cached token when the folder lookup is refused', () => {
            service.pickDestinations().subscribe({ error: () => { } });
            http.expectOne(FILE_URL('folder1'))
                .flush({}, { status: 401, statusText: 'Unauthorized' });

            service.token().subscribe();

            expect(flow.calls.length).toBe(2);
        });

        // The picker returned this id moments ago, so a 404 is a fault worth surfacing.
        it('fails when a picked folder cannot be read back', () => {
            let error: HttpErrorResponse;
            service.pickDestinations().subscribe({ error: (err: HttpErrorResponse) => error = err });

            http.expectOne(FILE_URL('folder1')).flush({}, { status: 404, statusText: 'Not Found' });

            expect(error.status).toBe(404);
        });
    });

    describe('importing', () => {

        it('asks the picker for files, not folders', () => {
            flow.responder = (url) => of(pickRedirect(url, { picked_file_ids: 'f1' }));
            let ids: string[];

            service.pickFiles().subscribe(picked => ids = picked);

            const params = new URL(flow.calls[0].url).searchParams;
            expect(ids).toEqual(['f1']);
            expect(params.get('allow_folder_selection')).toBe('false');
            expect(params.has('mimetypes')).toBe(false);
            expect(params.get('prompt')).toBe('consent');
            expect(params.get('trigger_onepick')).toBe('true');
        });

        it('reads a file id, name, size and type', () => {
            let file: DriveFile;

            service.describeFile('f1').subscribe(f => file = f);
            http.expectOne(FILE_URL('f1')).flush({ id: 'f1', name: 'notes.txt', size: '1234', mimeType: 'text/plain' });

            expect(file).toEqual({ id: 'f1', name: 'notes.txt', size: 1234, mimeType: 'text/plain' });
        });

        // Drive omits size for a Google Doc, and Number(undefined) is NaN -- which reads
        // as a size rather than as an absence.
        it('leaves size undefined when Drive gives none', () => {
            let file: DriveFile;

            service.describeFile('f1').subscribe(f => file = f);
            http.expectOne(FILE_URL('f1')).flush({ id: 'f1', name: 'Notes', mimeType: 'application/vnd.google-apps.document' });

            expect(file.size).toBeUndefined();
        });
    });
});
