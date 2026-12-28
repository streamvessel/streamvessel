import { Component, OnDestroy, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { forkJoin, Subscription, timer } from 'rxjs';
import { environment } from '../../../../../environments/environment';
import { GitHubAuthService } from '../../connectors/github/github-auth.service';
import { GitHubConnectionService } from '../../connectors/github/github-connection.service';
import { GitHubNotSignedIn, GitHubTokenStore, PENDING_PREFIX }
    from '../../connectors/github/github-token.store';
import { AuthorizationDeclined, DeviceCode, DeviceCodeExpired, GitHubToken }
    from '../../connectors/github/github-device-code';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';

export type ConnectState =
    'explain' | 'refused' | 'code' | 'checking' | 'empty' | 'name'
    | 'declined' | 'expired' | 'failed';

/** A connection to sign in again. Empty when the dialog is making a new one. */
export interface GitHubConnectData {
    connectionId?: string;
    connectionName?: string;
}

/** Where `verificationUri` always points; the field itself is optional on the wire. */
const DEVICE_URL = 'https://github.com/login/device';

@Component({
    selector: 'app-github-connect',
    templateUrl: './github-connect.component.html',
    styleUrls: ['./github-connect.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class GitHubConnectComponent implements OnInit, OnDestroy {

    /** Reused across this dialog's restarts, so an attempt cannot outlive itself. */
    readonly pendingId = PENDING_PREFIX + crypto.randomUUID();

    /** The connection being signed in again, if there is one. */
    readonly existingId?: string;
    readonly existingName?: string;

    state: ConnectState = 'explain';
    busy = false;
    copied = false;
    error = '';

    deviceCode?: DeviceCode;
    secondsLeft = 0;
    login = '';
    repositories: string[] = [];
    connectionName = '';

    private token?: GitHubToken;
    private savedId?: string;
    private destroyed = false;
    private flow = new Subscription();

    constructor(private auth: GitHubAuthService,
                private tokens: GitHubTokenStore,
                private connections: GitHubConnectionService,
                private registry: ConnectorRegistry,
                private ref: DynamicDialogRef,
                config: DynamicDialogConfig) {
        const data = (config.data ?? {}) as GitHubConnectData;
        this.existingId = data.connectionId;
        this.existingName = data.connectionName;
    }

    ngOnInit(): void {
        void this.open();
    }

    ngOnDestroy(): void {
        this.destroyed = true;
        this.flow.unsubscribe();
        void this.tokens.remove(this.pendingId);
    }

    get countdown(): string {
        const minutes = Math.floor(this.secondsLeft / 60);
        return `${minutes}:${`${this.secondsLeft % 60}`.padStart(2, '0')}`;
    }

    // The Continue / Try again click is the user gesture that backs request().
    async grantAccess(): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        let granted = false;
        try {
            granted = await this.auth.requestHostAccess();
        } catch {
            granted = false;
        } finally {
            this.busy = false;
        }
        if (granted) {
            void this.startFlow();
        } else {
            this.state = 'refused';
        }
    }

    restart(): void {
        if (this.busy) return;
        void this.startFlow();
    }

    openGitHub(): void {
        openTab(this.deviceCode?.verificationUri || DEVICE_URL);
    }

    chooseRepositories(): void {
        openTab(`https://github.com/apps/${environment.github?.appSlug}/installations/new`);
    }

    copyCode(): void {
        void navigator.clipboard.writeText(this.deviceCode?.userCode ?? '')
            .then(() => this.copied = true)
            .catch(() => this.copied = false);
    }

    /** Re-reads the account and its repositories. The token is still good here, so
     *  this is the recovery for a read that failed, not a reason to sign in again. */
    check(): void {
        if (this.busy) return;
        this.busy = true;
        this.error = '';
        this.state = 'checking';
        this.flow.add(forkJoin([
            this.connections.login(this.pendingId),
            this.registry.for({ connectionId: this.pendingId, rootId: '', connector: 'github' })
                .listRoots(this.pendingId),
        ]).subscribe({
            next: ([login, repositories]) => {
                this.login = login;
                this.repositories = repositories;
                // An existing connection has nothing left to ask, so it saves from here
                // and `busy` stays set until the write lands. Seeing no repositories
                // still stops on 'empty' rather than saving silently.
                if (this.existingId && repositories.length > 0) {
                    void this.moveToken(this.existingId);
                    return;
                }
                this.busy = false;
                this.connectionName = this.connectionName || login;
                this.state = repositories.length > 0 ? 'name' : 'empty';
            },
            // A 401 deletes the token on its way out, so re-reading can only fail again.
            error: e => {
                this.busy = false;
                if (e instanceof GitHubNotSignedIn) {
                    this.fail();
                    return;
                }
                this.state = 'checking';
                this.error = 'Could not read your GitHub account.';
            },
        }));
    }

    save(): void {
        if (this.busy || !this.connectionName.trim()) return;
        this.busy = true;
        this.error = '';
        // The record is written once. A second Save after a failed token write moves the
        // token again rather than creating a duplicate connection.
        if (this.savedId) {
            void this.moveToken(this.savedId);
            return;
        }
        this.flow.add(this.connections.create(this.connectionName.trim(), this.login).subscribe({
            // The record first, so a failure here leaves a connection that reports it is
            // not signed in rather than a token under an id nothing knows about.
            next: id => {
                this.savedId = id;
                void this.moveToken(id);
            },
            error: () => {
                this.busy = false;
                this.error = 'Could not save the connection.';
            },
        }));
    }

    cancel(): void {
        this.ref.close();
    }

    private async open(): Promise<void> {
        // A store that cannot be read must not stop a sign-in from starting.
        await this.tokens.sweepPending().catch(() => undefined);
        if (await this.auth.hasHostAccess()) {
            await this.startFlow();
            return;
        }
        this.state = 'explain';
    }

    private async startFlow(): Promise<void> {
        this.reset();
        this.busy = true;
        // A token from an abandoned attempt must not be read as this one's.
        await this.tokens.remove(this.pendingId);
        this.state = 'code';
        this.flow.add(this.auth.startDeviceFlow().subscribe({
            next: code => this.awaitAuthorization(code),
            error: () => this.fail(),
        }));
    }

    private awaitAuthorization(code: DeviceCode): void {
        this.busy = false;
        this.deviceCode = code;
        this.startCountdown(code.expiresInMs);
        this.flow.add(this.auth.awaitAuthorization(code).subscribe({
            next: token => void this.authorized(token),
            error: e => {
                if (e instanceof AuthorizationDeclined) this.state = 'declined';
                else if (e instanceof DeviceCodeExpired) this.state = 'expired';
                else this.fail();
                this.flow.unsubscribe();
            },
        }));
    }

    // awaitAuthorization subtracts its interval per round while each round also costs a
    // round trip, so its own expiry always lands later than this one. This is the
    // deadline the user is shown, so it is the one that decides.
    private startCountdown(expiresInMs: number): void {
        const expiresAt = Date.now() + expiresInMs;
        this.flow.add(timer(0, 1000).subscribe(() => {
            this.secondsLeft = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
            if (this.secondsLeft === 0) {
                this.flow.unsubscribe();
                this.state = 'expired';
            }
        }));
    }

    private async authorized(token: GitHubToken): Promise<void> {
        this.flow.unsubscribe();
        this.token = token;
        // Awaited: GitHubApiService refuses on a null token read, so a listing started
        // before this settles fails as "not signed in".
        await this.tokens.putPending(this.pendingId, token);
        if (this.destroyed) return;
        this.flow = new Subscription();
        this.check();
    }

    private async moveToken(id: string): Promise<void> {
        try {
            // put re-anchors the expiry at write time. This app's GitHub App does not
            // expire user tokens, so there is no expiry to move.
            await this.tokens.put(id, this.token);
            await this.tokens.remove(this.pendingId);
        } catch {
            this.busy = false;
            this.error = this.existingId
                ? 'Signing this connection in again did not finish.'
                : 'The connection was saved, but storing its sign-in did not finish.'
                    + ' You can sign it in again from the connections list.';
            return;
        }
        if (this.existingId) {
            const stillThere = await this.refreshRecordedLogin(id);
            if (!stillThere) {
                this.busy = false;
                this.error = 'That connection was removed while you were signing in.'
                    + ' Nothing was saved.';
                return;
            }
        }
        if (this.destroyed) return;
        this.busy = false;
        this.ref.close(id);
    }

    /** False when the record has gone, which takes the token back with it: one filed
     *  under an id nothing points at can never be reached again. */
    private async refreshRecordedLogin(id: string): Promise<boolean> {
        // A stale login on the row is not worth failing a sign-in that worked.
        const stillThere = await this.connections.setAccountIfPresent(id, this.login)
            .catch(() => true);
        if (!stillThere) {
            await this.tokens.remove(id).catch(() => undefined);
        }
        return stillThere;
    }

    private reset(): void {
        this.flow.unsubscribe();
        this.flow = new Subscription();
        this.deviceCode = undefined;
        this.copied = false;
        this.error = '';
    }

    private fail(): void {
        this.busy = false;
        this.state = 'failed';
    }
}

function openTab(url: string): void {
    window.open(url, '_blank', 'noopener,noreferrer');
}
