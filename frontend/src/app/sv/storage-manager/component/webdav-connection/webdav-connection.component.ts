import { Component, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { Subscription } from 'rxjs';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { WebDavProbeService } from '../../connectors/webdav/webdav-probe.service';
import { WebDavConnectionService } from '../../connectors/webdav/webdav-connection.service';
import { WebDavSecretStore } from '../../connectors/webdav/webdav-secret.store';
import {
    LoginFlowCredentials, LoginFlowTimedOut, LoginFlowUnavailable, WebDavLoginFlowService,
} from '../../connectors/webdav/webdav-login-flow.service';
import { WebDavConnection } from '../../service/dto/connection';
import { assertSecureUrl, InsecureWebDavUrl, WebDavClientService }
    from '../../connectors/webdav/webdav-client.service';
import { HostAccessService } from '../../service/host-access.service';
import { DialogGrants } from '../../common/dialog-grants';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { AnalyticsService, WebDavSignInOutcome } from '../../../../service/analytics.service';
import {
    getWebDavProviderTemplate, inferWebDavProvider, knownWebDavProvider, sameOrigin, serverRootOf,
    WebDavProviderId, WebDavProviderTemplate, WEBDAV_PROVIDER_TEMPLATES,
} from '../../connectors/webdav/webdav-providers';

@Component({
    selector: 'app-webdav-connection',
    templateUrl: './webdav-connection.component.html',
    styleUrls: ['./webdav-connection.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class WebDavConnectionComponent implements OnDestroy {

    // A copy, not the frozen source: p-select declares `options: any[]`, and strictTemplates
    // refuses a `readonly` array there (NG4). AOT-only — the unit specs override this
    // template, so only a build catches it.
    readonly providers: WebDavProviderTemplate[] = [...WEBDAV_PROVIDER_TEMPLATES];

    baseUrl = '';
    username = '';
    password = '';
    connectionName = '';

    provider: WebDavProviderId = 'generic';
    template: WebDavProviderTemplate = getWebDavProviderTemplate('generic');
    /** Where the app-password hint links to: the user's own server, not ours. */
    serverRoot = '';

    busy = false;
    tested = false;
    error = '';

    /**
     * The connection being edited, or null when making a new one.
     *
     * Until 3a there was no edit at all: this dialog minted a fresh UUID on every save,
     * and the connections list refused WebDAV rows an Edit button — so a typo'd address
     * or a rotated app password could only be repaired by deleting the connection and
     * retyping the lot, which also lost the saved workspace pointing at its id.
     */
    readonly editing: WebDavConnection | null = null;

    /** Latched once the user picks a provider, so a probe cannot overrule them. */
    private overridden = false;

    /**
     * Set once the user has asked for the password field instead of signing in at the
     * server, or once the server has answered that it does not offer the flow. Either way
     * the field stays, for this dialog.
     */
    private typingPassword = false;

    /** The page the user signs in on, once the server has handed it out. */
    loginUrl: string | null = null;
    /** Why sign-in is not on offer, or did not finish. Guidance, not an error. */
    signInNote = '';
    private waiting?: Subscription;
    /**
     * Bumped by every cancel. A start still in flight when the address changes has no
     * subscription yet for the cancel to close, so it checks this when it lands instead —
     * or the OLD server's ticket would be polled, and its app password then tested against
     * the NEW address: a credential sent to a server it was never minted for.
     */
    private signInRun = 0;
    /**
     * The address a minted password belongs to. The user never saw that secret, so an
     * address moved to another server drops it rather than sending it there on the next
     * Test — the stored-password rule in keepsStoredPassword, applied to this one.
     */
    private mintedFor: string | null = null;
    /**
     * The server at which sign-in fell back to the password field, because it has no login
     * flow or the flow broke. A fact about that server, so an address moved to another
     * offers sign-in again.
     */
    private fellBackAt: string | null = null;
    /** The password on screen is the one sign-in minted, not one the user typed. */
    private passwordFromSignIn = false;

    /** Origins this dialog newly granted are reported here, to its opener: see DialogGrants. */
    private readonly grants: DialogGrants | null;

    constructor(private probe: WebDavProbeService,
                private connections: WebDavConnectionService,
                private clients: WebDavClientService,
                private secrets: WebDavSecretStore,
                private hostAccess: HostAccessService,
                private loginFlow: WebDavLoginFlowService,
                private analytics: AnalyticsService,
                private ref: DynamicDialogRef,
                config: DynamicDialogConfig) {
        this.grants = config?.data?.grants ?? null;
        const existing = config?.data?.connection as WebDavConnection | undefined;
        if (!existing) {
            // A server picked on the welcome page: chosen by the user, so no probe overrules it.
            const picked = knownWebDavProvider(config?.data?.provider);
            if (picked) {
                this.overridden = true;
                this.applyProvider(picked);
            }
            return;
        }
        this.editing = existing;
        this.connectionName = existing.connectionName ?? '';
        this.username = existing.username ?? '';
        // Latched BEFORE urlChanged, because the provider was decided when the connection
        // was made: re-inferring it from the address would quietly move it, and a probe on
        // re-test must not either.
        this.overridden = true;
        this.applyProvider(existing.provider ?? 'generic');
        // Through urlChanged rather than assigning baseUrl, because it also derives
        // serverRoot — which is what the app-password hint's "Open <server>" link is
        // bound to. Assigning the field directly left that link missing on every edit.
        this.urlChanged(existing.baseUrl ?? '');
        // `password` stays empty on purpose. A stored secret is never shown back, and
        // empty is what the save path reads as "leave it alone".
    }

    /**
     * Tier 1 runs on every keystroke: URL shape alone, no request.
     *
     * Takes the value rather than reading the field, and the input binds one-way, because
     * `[(ngModel)]` alongside an explicit `(ngModelChange)` puts two listeners on one output
     * and this one ran against the PREVIOUS value — so the provider never moved off
     * 'generic', the app-password guidance never appeared, and the account-password warning
     * showed for a Nextcloud server. Only the e2e saw it: every unit spec calls this by hand
     * after assigning the field.
     */
    urlChanged(value: string): void {
        // The ticket belongs to the server it was issued by; a new address voids it.
        this.cancelSignIn();
        this.baseUrl = value ?? '';
        if (this.mintedFor && !sameOrigin(this.baseUrl, this.mintedFor)) {
            this.mintedFor = null;
            this.passwordFromSignIn = false;
            this.username = '';
            this.password = '';
            this.typingPassword = false;
        }
        if (this.fellBackAt && !sameOrigin(this.baseUrl, this.fellBackAt)) {
            this.fellBackAt = null;
            this.typingPassword = false;
            this.signInNote = '';
        }
        this.tested = false;
        this.error = '';
        this.serverRoot = serverRootOf(this.baseUrl);
        if (!this.overridden) {
            this.applyProvider(inferWebDavProvider(this.baseUrl));
        }
    }

    /**
     * Any credential edit invalidates the test, for the same reason a URL edit does: Save
     * gates on `tested`, and a password changed after a green test would otherwise be
     * saved unverified.
     */
    credentialChanged(field: 'username' | 'password', value: string): void {
        this[field] = value ?? '';
        this.tested = false;
        if (field === 'password') {
            this.passwordFromSignIn = false;
        }
    }

    /**
     * The guard is not defensive tidiness. p-select emits ngModelChange while it writes
     * its OWN initial value, so without it `overridden` latched before the user had touched
     * anything and every detected provider was then discarded: a Nextcloud address stayed
     * "Other WebDAV server", the app-password guidance never appeared, and the dialog warned
     * about storing an account password for a server that has app passwords.
     *
     * Invisible to the unit specs, which override this template and never build a dropdown.
     */
    providerChosenByUser(provider: WebDavProviderId): void {
        if (provider === this.provider) {
            return;
        }
        this.overridden = true;
        this.applyProvider(provider);
        if (!this.offersSignIn) {
            this.cancelSignIn();
        }
    }

    /**
     * Whether the password field is replaced by "Sign in at your server".
     *
     * Offered on detection's GUESS, not on a check: Nextcloud and ownCloud are
     * indistinguishable by path, a pre-flight request would need a host grant before the
     * user had asked for anything, and the server's own answer to the start is the only
     * reliable signal anyway. A start it does not understand falls back to the field.
     *
     * Never over plain http: the user types their account password on that page. Nor once
     * a password is in the box, so a probe that re-reads the server as Nextcloud cannot
     * hide what the user typed.
     */
    get offersSignIn(): boolean {
        return this.template.supportsLoginFlow && !this.typingPassword && !this.password
            && this.serverRoot.startsWith('https://');
    }

    /** Waiting for the user to approve on their server. */
    get signingIn(): boolean {
        return !!this.loginUrl;
    }

    typePasswordInstead(): void {
        this.cancelSignIn();
        this.typingPassword = true;
        this.signInNote = '';
    }

    /**
     * Login Flow v2: the server hands out a page and a ticket, the user signs in on the
     * page, and the ticket eventually answers with an app password minted for this
     * connection — the same credential they would otherwise create by hand and paste.
     *
     * The same order as test(), for the same reason: the start is a cross-origin POST, so
     * the grant comes first, and the address is checked before the grant because Basic
     * travels on what follows.
     *
     * The page is opened with window.open as a convenience, and also offered as a plain
     * link. A permission prompt consumes the click's user activation, so after one the
     * browser may block the window — and a link the user clicks is never blocked. Both
     * reach the system browser on every target: Electron's window-open handler sends
     * http(s) to the OS browser rather than opening it inside the app.
     */
    async signIn(): Promise<void> {
        if (this.busy || !this.offersSignIn) return;
        this.busy = true;
        this.error = '';
        this.signInNote = '';
        const run = ++this.signInRun;
        try {
            const baseUrl = this.baseUrl.trim();
            assertSecureUrl(baseUrl);
            if (!await this.grant(baseUrl, 'sign you in there')) return;
            const started = await this.loginFlow.start(baseUrl);
            if (run !== this.signInRun) return;
            this.loginUrl = started.loginUrl;
            this.trackSignIn('offered');
            window.open(started.loginUrl, '_blank', 'noopener');
            this.waiting = this.loginFlow.waitForCredentials(started).subscribe({
                next: credentials => this.signedIn(credentials),
                error: error => this.signInStopped(error),
            });
        } catch (e) {
            // A stale answer about a server nobody is asking any more.
            if (run !== this.signInRun) return;
            if (e instanceof LoginFlowUnavailable) {
                // The detection: this server does not offer the flow. Not an error — the
                // password field is a perfectly good way in, and it is what is left.
                this.trackSignIn('not_offered');
                this.fellBackAt = this.baseUrl.trim();
                this.typingPassword = true;
                this.signInNote = 'This server does not offer sign-in from here, '
                    + `so create an ${this.template.secretLabel.toLowerCase()} and enter it instead.`;
            } else {
                // Unreachable is not "no flow": the password field would not reach it
                // either, so falling back would only move the failure.
                this.trackSignIn('failed');
                this.error = describe(e);
            }
        } finally {
            this.busy = false;
        }
    }

    cancelSignIn(): void {
        this.signInRun++;
        this.waiting?.unsubscribe();
        this.waiting = undefined;
        this.loginUrl = null;
    }

    ngOnDestroy(): void {
        // Closing the dialog, by Cancel or by its X, destroys it. Nothing may go on polling
        // the user's server after that.
        this.cancelSignIn();
    }

    /**
     * The minted password is then treated exactly as a typed one: shown masked in the
     * field, and put through the same Test, which is what proves the base address works
     * and not merely that the login did.
     */
    private signedIn(credentials: LoginFlowCredentials): void {
        this.cancelSignIn();
        this.trackSignIn('completed');
        this.typingPassword = true;
        this.mintedFor = this.baseUrl.trim();
        this.passwordFromSignIn = true;
        this.tested = false;
        this.username = credentials.loginName;
        this.password = credentials.appPassword;
        void this.test();
    }

    private signInStopped(error: unknown): void {
        this.cancelSignIn();
        this.trackSignIn(error instanceof LoginFlowTimedOut ? 'timed_out' : 'failed');
        if (error instanceof LoginFlowTimedOut) {
            // Still on offer: the user may simply have been interrupted.
            this.signInNote = 'That took too long. Sign in again, or enter an app password instead.';
            return;
        }
        this.fellBackAt = this.baseUrl.trim();
        this.typingPassword = true;
        this.signInNote = 'Signing in did not finish, so enter an app password instead.';
    }

    /**
     * Grant, then probe, then validate — and the order is load-bearing.
     *
     * Probing before the grant makes detection tiers 2 and 3 dead code: an un-granted
     * cross-origin fetch rejects with TypeError (the default mode is 'cors', so there is no
     * opaque response), both probe halves catch, and every answer silently degrades to the
     * Tier 1 URL guess. The Test click is the user gesture chrome.permissions.request needs.
     *
     * Validation is a real PROPFIND. listRoots returns a constant and issues no request, so
     * testing through it would go green against a wrong password on an unreachable host.
     */
    async test(): Promise<void> {
        // Not while signing in: a Test of the old password still running when the minted
        // one lands would mark the new one tested without its ever being sent.
        if (this.busy || this.signingIn) return;
        this.busy = true;
        this.tested = false;
        this.error = '';
        try {
            const candidate = {
                baseUrl: this.baseUrl.trim(),
                username: this.username.trim(),
                password: await this.effectivePassword(),
            };
            // Before a grant is even requested, let alone a request sent: Basic auth puts
            // the password on every one of them. forCredentials checks this too, but that
            // runs after the grant and the probe.
            assertSecureUrl(candidate.baseUrl);
            if (!await this.grant(candidate.baseUrl)) {
                this.trackTest('GrantDenied');
                return;
            }
            this.applyProbe(await this.probe.probe(candidate.baseUrl));
            const client = await this.clients.forCredentials(candidate);
            await client.getDirectoryContents('/');
            this.tested = true;
            this.trackTest();
        } catch (e) {
            this.error = describe(e);
            this.trackTest(failureName(e));
        } finally {
            this.busy = false;
        }
    }

    save(): void {
        if (this.busy || this.signingIn || !this.tested || !this.complete()) return;
        this.busy = true;
        this.error = '';
        this.grants?.keep();
        const saved$ = this.editing
            ? this.connections.update(this.editing, {
                connectionName: this.connectionName.trim(),
                baseUrl: this.baseUrl.trim(),
                username: this.username.trim(),
                provider: this.provider,
                // Empty means unchanged, which is what an edit that only fixed the
                // address sends.
                password: this.password || undefined,
            })
            : this.connections.create(this.connectionName.trim(), this.baseUrl.trim(),
                                      this.username.trim(), this.provider, this.password);
        saved$
            .subscribe({
                next: id => {
                    this.busy = false;
                    this.trackSaved();
                    this.ref.close(id);
                },
                error: () => {
                    this.busy = false;
                    this.error = 'Could not save the connection.';
                },
            });
    }

    cancel(): void {
        this.ref.close();
    }

    /**
     * A new connection needs a password typed; an edit does not, because the stored one
     * is still there and is what a blank box means — but only while that stored password
     * still belongs to the address on screen. Point the edit at another server and a
     * password becomes required again, so the user is asked for one rather than having
     * the old server's sent to the new one.
     */
    complete(): boolean {
        const filled = !!(this.connectionName.trim() && this.baseUrl.trim() && this.username.trim());
        return filled && (this.keepsStoredPassword || !!this.password);
    }

    /**
     * What to authenticate the test with: the typed password, or the stored one when
     * editing and the box was left blank.
     *
     * Read here rather than resolved inside the client service because the address being
     * tested may be one the user has just changed, so the stored RECORD is the wrong
     * thing to build a client from — only its secret is still valid. Held in a local and
     * never in a field, so it cannot reach the template.
     */
    private async effectivePassword(): Promise<string> {
        if (this.password || !this.editing || !this.keepsStoredPassword) return this.password;
        const stored = await this.secrets.get(this.editing.connectionId);
        return stored?.password ?? '';
    }

    /**
     * Whether the blank box still means "the stored one".
     *
     * ONLY while the address still names the server that password was created for. The
     * secret is keyed by connection id and carries no origin of its own, so without this
     * check an edit that retypes the address — the most ordinary repair there is, and the
     * one the hint invites by saying the box may be left blank — would send server A's
     * app password to server B as Basic auth on the very first PROPFIND, and then store
     * it against B on save. A typo that happens to resolve is enough.
     *
     * Compared by origin rather than by the whole URL, because moving to a different
     * folder on the same server is not a different server and must not force a retype.
     * An address that will not parse counts as different: unparseable is not "the same".
     */
    get keepsStoredPassword(): boolean {
        return !!this.editing && sameOrigin(this.baseUrl, this.editing.baseUrl);
    }

    /** Asserted here rather than left to forCredentials, so the probe has one too. */
    private async grant(baseUrl: string, action = 'test this connection'): Promise<boolean> {
        let host: string;
        try {
            host = new URL(baseUrl).hostname;
        } catch {
            this.error = 'That does not look like a web address.';
            return false;
        }
        const origins = this.clients.originsFor(baseUrl);
        // Only with someone to report to. originsGranted answers true off the extension,
        // so desktop never reports a grant, which is right: only the extension gives back.
        const had = !this.grants || await this.hostAccess.originsGranted(origins);
        const granted = await this.hostAccess.ensureOrigins(
            host, origins, `Stream Vessel needs permission to reach ${host} to ${action}.`);
        if (!granted) {
            this.error = `Permission to reach ${host} was declined.`;
        } else if (!had) {
            this.grants?.add(origins);
        }
        return granted;
    }

    /** A test's outcome: `errorName` for a failure, none for a success. */
    private trackTest(errorName?: WebDavTestFailure): void {
        const context = this.editing ? 'edit' : 'create';
        report(() => errorName
            ? this.analytics.trackConnectionTestFailed(
                ConnectionTypeEnum.local, errorName, this.provider, context, undefined, 'webdav')
            : this.analytics.trackConnectionTestSucceeded(
                ConnectionTypeEnum.local, this.provider, context, undefined, 'webdav'));
    }

    private trackSaved(): void {
        report(() => this.editing
            ? this.analytics.trackConnectionUpdate(ConnectionTypeEnum.local, undefined, undefined, 'webdav')
            : this.analytics.trackConnectionCreate(ConnectionTypeEnum.local, this.provider, undefined, undefined,
                'webdav', this.passwordFromSignIn ? 'login_flow' : 'password'));
    }

    private trackSignIn(outcome: WebDavSignInOutcome): void {
        report(() => this.analytics.trackWebDavSignIn(outcome, this.provider));
    }

    private applyProbe(result: { provider: WebDavProviderId }): void {
        if (!this.overridden) {
            this.applyProvider(result.provider);
        }
    }

    private applyProvider(provider: WebDavProviderId): void {
        this.provider = provider;
        this.template = getWebDavProviderTemplate(provider);
    }
}

/**
 * Every send is called from inside a test, a sign-in or a save: one that throws must not turn a
 * passed test into a failed one, or stop the dialog closing. Logged instead, as the upload
 * executor does.
 */
function report(send: () => void): void {
    try {
        send();
    } catch (err) {
        console.error('WebDAV analytics failed', err);
    }
}

/** Why a test failed: the one classification behind both analytics and describe(), never the address. */
type WebDavTestFailure = 'InsecureUrl' | 'GrantDenied' | 'Unauthorized' | 'Forbidden' | 'NotFound' | 'Unreachable';

function failureName(error: unknown): WebDavTestFailure {
    if (error instanceof InsecureWebDavUrl) return 'InsecureUrl';
    switch ((error as { status?: number })?.status) {
        case 401: return 'Unauthorized';
        case 403: return 'Forbidden';
        case 404: return 'NotFound';
        default: return 'Unreachable';
    }
}

/** Worded for a reader. A 401 here means the credential, not a lost session. */
function describe(error: unknown): string {
    switch (failureName(error)) {
        case 'InsecureUrl': return (error as InsecureWebDavUrl).message;
        // Not "rejected that username and password": the client sends Basic and only Basic, so
        // a server configured for Digest answers 401 to entirely correct credentials and this
        // cannot tell the two apart. Naming both is honest; asserting one is not.
        case 'Unauthorized':
            return 'The server would not accept that sign-in. Check the user name and password, '
                + 'and note that only servers offering Basic authentication are supported.';
        // Authenticated, then refused: a different problem from a wrong password, and saying
        // "wrong password" sends the user to re-type a correct one.
        case 'Forbidden': return 'That account signed in but is not allowed to read that folder.';
        case 'NotFound': return 'The server has no folder at that address.';
        default: return 'Could not reach that server. Check the address and try again.';
    }
}
