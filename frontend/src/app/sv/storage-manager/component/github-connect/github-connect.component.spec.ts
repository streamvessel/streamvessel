import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { defer, of, Subject, throwError } from 'rxjs';
import { GitHubConnectComponent } from './github-connect.component';
import { GitHubAuthService } from '../../connectors/github/github-auth.service';
import { GitHubConnectionService } from '../../connectors/github/github-connection.service';
import { GitHubTokenStore } from '../../connectors/github/github-token.store';
import { AuthorizationDeclined, DeviceCode, DeviceCodeExpired, GitHubToken, } from '../../connectors/github/github-device-code';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { GitHubNotSignedIn } from '../../connectors/github/github-token.store';
import { Connector } from '../../connectors/connector';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { expectCalledBefore } from '../../../../../testing/call-order';
import { spyObj } from '../../../../../testing/spy-obj';

const CODE: DeviceCode = {
    userCode: 'WDJB-MJHT',
    verificationUri: 'https://github.com/login/device',
    deviceCode: 'dc-1',
    intervalMs: 5_000,
    expiresInMs: 900_000,
};
const TOKEN: GitHubToken = { accessToken: 'gho_1' };

describe('GitHubConnectComponent', () => {
    let fixture: ComponentFixture<GitHubConnectComponent>;
    let component: GitHubConnectComponent;
    let auth: MockedObject<GitHubAuthService>;
    let tokens: MockedObject<GitHubTokenStore>;
    let connections: MockedObject<GitHubConnectionService>;
    let connector: MockedObject<Connector>;
    let ref: MockedObject<DynamicDialogRef>;
    let config: DynamicDialogConfig;
    /** Emitted into by hand, so a test can decide when authorization lands. Replaced on
     *  every call, because the real one returns a fresh observable and an errored
     *  Subject would otherwise replay its error into the next attempt. */
    let authorized: Subject<GitHubToken>;

    beforeEach(() => {
        auth = spyObj<GitHubAuthService>('GitHubAuthService', ['requestHostAccess', 'hasHostAccess', 'startDeviceFlow', 'awaitAuthorization']);
        auth.hasHostAccess.mockResolvedValue(true);
        auth.requestHostAccess.mockResolvedValue(true);
        auth.startDeviceFlow.mockReturnValue(of(CODE));
        auth.awaitAuthorization.mockImplementation(() => authorized = new Subject<GitHubToken>());

        tokens = spyObj<GitHubTokenStore>('GitHubTokenStore', ['put', 'putPending', 'get', 'remove', 'sweepPending']);
        tokens.put.mockResolvedValue();
        tokens.putPending.mockResolvedValue();
        tokens.remove.mockResolvedValue();
        tokens.sweepPending.mockResolvedValue();

        connections = spyObj<GitHubConnectionService>('GitHubConnectionService', ['login', 'create', 'setAccountIfPresent']);
        connections.login.mockReturnValue(of('octocat'));
        connections.create.mockReturnValue(of('new-id'));
        connections.setAccountIfPresent.mockResolvedValue(true);

        connector = fakeConnector();
        connector.listRoots.mockReturnValue(of(['octocat/hello-world']));
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        config = { data: {} } as DynamicDialogConfig;

        TestBed.configureTestingModule({
            declarations: [GitHubConnectComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: GitHubAuthService, useValue: auth },
                { provide: GitHubTokenStore, useValue: tokens },
                { provide: GitHubConnectionService, useValue: connections },
                // The real registry throws on an unregistered id.
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                { provide: DynamicDialogRef, useValue: ref },
                { provide: DynamicDialogConfig, useValue: config },
            ],
        });
        fixture = TestBed.createComponent(GitHubConnectComponent);
        component = fixture.componentInstance;
    });

    /** ngOnInit's work is two awaits deep before the flow starts. */
    const settle = () => new Promise(resolve => setTimeout(resolve));

    async function open(): Promise<void> {
        component.ngOnInit();
        await settle();
    }

    describe('asking for the host grant', () => {
        it('skips the explanation when the grant is already held', async () => {
            await open();

            expect(component.state).toBe('code');
            expect(auth.requestHostAccess).not.toHaveBeenCalled();
        });

        it('explains first when it is not', async () => {
            auth.hasHostAccess.mockResolvedValue(false);

            await open();

            expect(component.state).toBe('explain');
            expect(auth.startDeviceFlow).not.toHaveBeenCalled();
        });

        it('relabels rather than dead-ends when the grant is refused', async () => {
            auth.hasHostAccess.mockResolvedValue(false);
            auth.requestHostAccess.mockResolvedValue(false);
            await open();

            await component.grantAccess();

            expect(component.state).toBe('refused');
        });

        // Chrome rejects rather than resolving false in some paths; a throw escaping here
        // would leave the dialog stuck on the explanation with no error.
        it('reads a thrown request as a refusal', async () => {
            auth.hasHostAccess.mockResolvedValue(false);
            auth.requestHostAccess.mockRejectedValue(new Error('no gesture'));
            await open();

            await component.grantAccess();

            expect(component.state).toBe('refused');
        });
    });

    describe('showing the code', () => {
        it('clears an abandoned attempt before asking for a new code', async () => {
            await open();

            expect(tokens.remove).toHaveBeenCalledWith(component.pendingId);
            expectCalledBefore(tokens.remove, auth.startDeviceFlow);
        });

        it('shows the code it was given', async () => {
            await open();

            expect(component.deviceCode).toBe(CODE);
            expect(component.busy).toBe(false);
        });

        it('fails outright when no code can be fetched', async () => {
            auth.startDeviceFlow.mockReturnValue(throwError(() => new Error('offline')));

            await open();

            expect(component.state).toBe('failed');
            expect(component.busy).toBe(false);
        });

        it('stops on a decline', async () => {
            await open();

            authorized.error(new AuthorizationDeclined());

            expect(component.state).toBe('declined');
        });

        it('stops on GitHub reporting the code expired', async () => {
            await open();

            authorized.error(new DeviceCodeExpired());

            expect(component.state).toBe('expired');
        });

        it('stops on anything else', async () => {
            await open();

            authorized.error(new Error('bad response'));

            expect(component.state).toBe('failed');
        });
    });

    describe('the countdown', () => {
        it('counts down from the code lifetime', fakeAsync(() => {
            component.ngOnInit();
            tick();
            tick(1000);

            expect(component.secondsLeft).toBe(899);
            expect(component.countdown).toBe('14:59');
            discardFlow();
        }));

        // awaitAuthorization counts expiry off its own polls, each of which also costs a
        // round trip, so it always notices later than this does. Without the cancel a
        // token arriving after zero would walk a dialog that says it expired into `name`.
        it('cancels the poll when it reaches zero', fakeAsync(() => {
            component.ngOnInit();
            tick();
            tick(CODE.expiresInMs);

            expect(component.state).toBe('expired');

            authorized.next(TOKEN);
            tick();

            expect(component.state).toBe('expired');
            expect(tokens.putPending).not.toHaveBeenCalled();
            discardFlow();
        }));

        function discardFlow(): void {
            component.ngOnDestroy();
        }
    });

    describe('after authorization', () => {
        async function authorize(): Promise<void> {
            await open();
            authorized.next(TOKEN);
            await settle();
        }

        // GitHubApiService refuses on a null token read, so a listing started before the
        // put settles fails as "not signed in" on a connection that just signed in.
        it('files the token before reading anything with it', async () => {
            let settlePut: () => void;
            tokens.putPending.mockReturnValue(new Promise<void>(resolve => settlePut = resolve));
            await open();

            authorized.next(TOKEN);
            await settle();
            expect(connections.login).not.toHaveBeenCalled();

            settlePut();
            await settle();
            expect(connections.login).toHaveBeenCalledWith(component.pendingId);
        });

        it('offers the install screen when there are no repositories', async () => {
            connector.listRoots.mockReturnValue(of([]));

            await authorize();

            expect(component.state).toBe('empty');
            expect(component.login).toBe('octocat');
        });

        it('goes on to naming when there are', async () => {
            await authorize();

            expect(component.state).toBe('name');
            expect(component.repositories).toEqual(['octocat/hello-world']);
            expect(component.connectionName).toBe('octocat');
        });

        // The token is good here, so re-reading is the recovery — not a new device code.
        it('offers a retry that re-reads without signing in again', async () => {
            connections.login.mockReturnValue(throwError(() => new Error('500')));
            await authorize();
            expect(component.state).toBe('checking');
            expect(component.error).toBeTruthy();
            auth.startDeviceFlow.mockClear();

            connections.login.mockReturnValue(of('octocat'));
            component.check();

            expect(component.state).toBe('name');
            expect(auth.startDeviceFlow).not.toHaveBeenCalled();
        });

        it('re-reads on Refresh', async () => {
            connector.listRoots.mockReturnValue(of([]));
            await authorize();

            connector.listRoots.mockReturnValue(of(['acme/build-artifacts']));
            component.check();

            expect(component.state).toBe('name');
        });
    });

    describe('saving', () => {
        async function reachName(): Promise<void> {
            await open();
            authorized.next(TOKEN);
            await settle();
        }

        it('moves the token onto the saved connection and clears the pending one', async () => {
            await reachName();
            tokens.put.mockClear();

            component.save();
            await settle();

            expect(connections.create).toHaveBeenCalledWith('octocat', 'octocat');
            expect(tokens.put).toHaveBeenCalledWith('new-id', TOKEN);
            expect(tokens.remove).toHaveBeenCalledWith(component.pendingId);
            expect(ref.close).toHaveBeenCalledWith('new-id');
        });

        it('keeps the dialog open when the save fails', async () => {
            await reachName();
            connections.create.mockReturnValue(throwError(() => new Error('storage full')));

            component.save();
            await settle();

            expect(component.state).toBe('name');
            expect(component.error).toBeTruthy();
            expect(ref.close).not.toHaveBeenCalled();
        });

        it('refuses to save an empty name', async () => {
            await reachName();
            component.connectionName = '   ';

            component.save();

            expect(connections.create).not.toHaveBeenCalled();
        });
    });

    describe('starting over', () => {
        it('clears the abandoned token again before the new code', async () => {
            await open();
            authorized.error(new AuthorizationDeclined());
            tokens.remove.mockClear();
            auth.startDeviceFlow.mockClear();

            component.restart();
            await settle();

            expect(tokens.remove).toHaveBeenCalledWith(component.pendingId);
            expectCalledBefore(tokens.remove, auth.startDeviceFlow);
            expect(component.state).toBe('code');
        });

        it('ignores a second click while the first is still running', async () => {
            await open();
            component.busy = true;

            component.restart();

            expect(auth.startDeviceFlow).toHaveBeenCalledTimes(1);
        });
    });

    // GitHubApiService deletes the token on a 401 and reports it this way, so re-reading
    // can only fail again. Signing in is the only recovery.
    it('sends a rejected token back to signing in, not to a retry', async () => {
        await open();
        authorized.next(TOKEN);
        await settle();
        expect(component.state).toBe('name');

        connections.login.mockReturnValue(throwError(() => new GitHubNotSignedIn()));
        component.check();

        expect(component.state).toBe('failed');
    });

    // The fakes are synchronous everywhere else, so an emission lands inside subscribe()
    // before the subscription is filed. Only a deferred one proves the filing works.
    it('still reports a reply that arrives after the call returns', async () => {
        await open();
        connections.login.mockReturnValue(defer(() => Promise.resolve('octocat')));

        authorized.next(TOKEN);
        await settle();

        expect(component.state).toBe('name');
    });

    describe('when the save half-lands', () => {
        async function reachName(): Promise<void> {
            await open();
            authorized.next(TOKEN);
            await settle();
        }

        it('keeps the dialog open and says so when the token cannot be stored', async () => {
            await reachName();
            tokens.put.mockRejectedValue(new Error('quota'));

            component.save();
            await settle();

            expect(component.busy).toBe(false);
            expect(component.error).toBeTruthy();
            expect(ref.close).not.toHaveBeenCalled();
        });

        // The record is already written; creating a second one would leave a duplicate.
        it('retries the token without creating the connection twice', async () => {
            await reachName();
            tokens.put.mockRejectedValue(new Error('quota'));
            component.save();
            await settle();

            tokens.put.mockResolvedValue();
            component.save();
            await settle();

            expect(connections.create).toHaveBeenCalledTimes(1);
            expect(ref.close).toHaveBeenCalledWith('new-id');
        });
    });

    describe('closing at an awkward moment', () => {
        it('writes nothing more when destroyed as the token arrives', async () => {
            let settlePut: () => void;
            tokens.putPending.mockReturnValue(new Promise<void>(resolve => settlePut = resolve));
            await open();
            authorized.next(TOKEN);
            await settle();

            component.ngOnDestroy();
            settlePut();
            await settle();

            expect(connections.login).not.toHaveBeenCalled();
        });

        // Not just ignored on arrival: the write is cancelled, so no record is created
        // for a dialog nobody is looking at.
        it('abandons a save in flight', async () => {
            await open();
            authorized.next(TOKEN);
            await settle();
            const created = new Subject<string>();
            connections.create.mockReturnValue(created);
            component.save();
            expect(created.observed).toBe(true);

            component.ngOnDestroy();

            expect(created.observed).toBe(false);
            created.next('new-id');
            await settle();
            expect(ref.close).not.toHaveBeenCalled();
        });
    });

    describe('what it renders', () => {
        it('shows the code the user types, never the one we keep', async () => {
            await open();
            fixture.detectChanges();

            const shown = fixture.nativeElement
                .querySelector('[data-testid="github-connect-user-code"]').textContent.trim();
            expect(shown).toBe(CODE.userCode);
            expect(fixture.nativeElement.textContent).not.toContain(CODE.deviceCode);
        });

        it('explains the approval an organization needs', async () => {
            connector.listRoots.mockReturnValue(of([]));
            await open();
            authorized.next(TOKEN);
            await settle();
            fixture.detectChanges();

            expect(fixture.nativeElement.querySelector('[data-testid="github-connect-org-note"]')
                .textContent).toContain('owner has to approve');
            expect.soft(fixture.nativeElement.querySelector('[data-testid="github-connect-choose-repos"]')).toBeTruthy();
            expect.soft(fixture.nativeElement.querySelector('[data-testid="github-connect-save"]')).toBeNull();
        });

        it('lists what the connection will open', async () => {
            connector.listRoots.mockReturnValue(of(['octocat/hello-world', 'acme/build']));
            await open();
            authorized.next(TOKEN);
            await settle();
            fixture.detectChanges();

            expect(fixture.nativeElement.querySelector('[data-testid="github-connect-repositories"]')
                .textContent).toContain('octocat/hello-world');
        });
    });

    // The extension opens a tab per toolbar click, so two of these can run at once. One
    // shared key lets either read the other's account and save it under its own token.
    describe('two dialogs at once', () => {
        it('keeps its pending sign-in to itself', () => {
            const other = TestBed.createComponent(GitHubConnectComponent).componentInstance;

            expect(component.pendingId).not.toBe(other.pendingId);
        });

        it('reuses its own key across a restart rather than growing', async () => {
            await open();
            const first = component.pendingId;
            authorized.error(new AuthorizationDeclined());

            component.restart();
            await settle();

            expect(component.pendingId).toBe(first);
        });
    });

    it('takes its pending sign-in with it when it closes', async () => {
        await open();
        tokens.remove.mockClear();

        component.ngOnDestroy();

        expect(tokens.remove).toHaveBeenCalledWith(component.pendingId);
    });

    it('stops polling when the dialog is destroyed', async () => {
        await open();

        component.ngOnDestroy();
        authorized.next(TOKEN);
        await settle();

        expect(tokens.putPending).not.toHaveBeenCalled();
    });

    // A tab killed mid-sign-in never runs the teardown that clears its key. Its own is
    // safe from the sweep because it is not written until GitHub authorizes, and is dated.
    it('clears sign-ins abandoned by earlier attempts', async () => {
        await open();

        expect(tokens.sweepPending).toHaveBeenCalled();
    });

    it('files its pending sign-in as pending, so a sweep can date it', async () => {
        await open();

        authorized.next(TOKEN);
        await settle();

        expect(tokens.putPending).toHaveBeenCalledWith(component.pendingId, TOKEN);
    });

    // A connection whose token GitHub rejected is the whole reason this exists: it keeps
    // its name and its place in the list, so nothing about it is asked again.
    describe('signing an existing connection back in', () => {

        beforeEach(() => {
            config.data = { connectionId: 'existing-1', connectionName: 'My repos' };
            fixture = TestBed.createComponent(GitHubConnectComponent);
            component = fixture.componentInstance;
        });

        async function signIn(): Promise<void> {
            await open();
            authorized.next(TOKEN);
            await settle();
        }

        // Revoking the app is what usually ends a token, and it takes the installation
        // with it. Filing the new token silently would hand back a connection that opens
        // an empty list with nothing said; the new-connection flow has a state for this.
        it('stops on the empty state when it can see no repositories', async () => {
            connector.listRoots.mockReturnValue(of([]));

            await signIn();

            expect(component.state).toBe('empty');
            expect(tokens.put).not.toHaveBeenCalledWith('existing-1', TOKEN);
            expect(ref.close).not.toHaveBeenCalled();
        });

        it('writes the new token under the id the connection already has', async () => {
            await signIn();

            expect(tokens.put).toHaveBeenCalledWith('existing-1', TOKEN);
            expect(connections.create).not.toHaveBeenCalled();
            expect(ref.close).toHaveBeenCalledWith('existing-1');
        });

        it('never asks for a name', async () => {
            await signIn();

            expect(component.state).not.toBe('name');
        });

        // Reset after the flow starts: startFlow clears the key too, so an assertion
        // over the whole run passes without moveToken removing anything.
        it('takes its pending key with it', async () => {
            await open();
            tokens.remove.mockClear();

            authorized.next(TOKEN);
            await settle();

            expect(tokens.remove).toHaveBeenCalledWith(component.pendingId);
        });

        it('records the login it ended up signed in as', async () => {
            connections.login.mockReturnValue(of('hubot'));

            await signIn();

            expect(connections.setAccountIfPresent).toHaveBeenCalledWith('existing-1', 'hubot');
        });

        // Deleting a connection removes its token too, so writing one back afterwards
        // would leave a live token under an id nothing points at — unreachable, and
        // never swept, which is the leak this issue set out to close.
        it('takes its token back when the connection was removed while it was open', async () => {
            connections.setAccountIfPresent.mockResolvedValue(false);
            await signIn();

            expect(tokens.remove).toHaveBeenCalledWith('existing-1');
            expect(component.error).toContain('removed while you were signing in');
            expect(ref.close).not.toHaveBeenCalled();
        });

        // The token is the point; a stale label on the row is not worth failing over.
        it('still reports success when only the label could not be rewritten', async () => {
            connections.setAccountIfPresent.mockRejectedValue(new Error('quota'));

            await signIn();

            expect(ref.close).toHaveBeenCalledWith('existing-1');
        });

        it('keeps the dialog open and offers a retry when the token cannot be stored', async () => {
            tokens.put.mockRejectedValue(new Error('quota'));

            await signIn();

            expect(ref.close).not.toHaveBeenCalled();
            expect(component.error).toBeTruthy();
            expect(component.busy).toBe(false);
        });

        it('finishes on the retry without asking GitHub again', async () => {
            tokens.put.mockRejectedValue(new Error('quota'));
            await signIn();
            auth.startDeviceFlow.mockClear();

            tokens.put.mockResolvedValue();
            component.check();
            await settle();

            expect(ref.close).toHaveBeenCalledWith('existing-1');
            expect(auth.startDeviceFlow).not.toHaveBeenCalled();
        });
    });
});
