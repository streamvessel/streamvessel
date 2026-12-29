import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { Connection, isObjectStorage, isShareableConnection } from '../../service/dto/connection';
import { Component, ElementRef, HostBinding, EventEmitter, inject, Input, OnInit, Output, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { Observable } from 'rxjs';
import { AbstractControl, FormBuilder, FormsModule, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { ConfirmationService } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { InputGroupModule } from 'primeng/inputgroup';
import { InputGroupAddonModule } from 'primeng/inputgroupaddon';
import { SelectModule } from 'primeng/select';
import { SelectButtonModule } from 'primeng/selectbutton';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { ProgressSpinnerModule } from 'primeng/progressspinner';
import { DividerModule } from 'primeng/divider';
import { ConnectionShareService } from '../../connectors/s3/backend/connection-share.service';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { AccountService } from '../../../common/service/account.service';
import { AccessLevel, buildShareRequest, ConnectionShare, isInvitationResendLimit, MAX_KEY_PREFIX_LENGTH, normalizedPrefixLength, revokeSucceeded, scopeKey, scopeKeyOf } from '../../service/dto/connection-share';
import { carriesHistory, clampHistory, historyAtLevel, HISTORY_PURGE_CONSEQUENCE, HISTORY_UPLOAD_ONLY_REASON, historyLabel, historyOptions, LEVEL_OPTIONS, levelLabel, strongerLevel } from '../../common/access-level';
import { HistoryAccess, keepsHistory } from '../../common/history-access';
import { addTrailingSlashIfStringIsNotEmpty } from '../../common/key-path';
import { isInvite, shareReaches, shareScopeLabel } from '../../common/share-scope';
import { ConnectorId } from '../../connectors/connector-id';
import { rootNoun, schemeFor } from '../../connectors/connector-scheme';
import { ShareListComponent } from './share-list.component';
import { bucketPathValidator } from '../../../common/validators/validators';
import { parseBucketPath } from '@stream-vessel/s3-endpoint-kit';
import { isSystemContainer } from '../../connectors/azure/azure-endpoint';

export interface ManageAccessData {
    /** Absent when the dialog is opened from the sharing page, which picks the connection itself. */
    connectionId?: string;
    /** `bucket/prefix/`, when opened from a folder in the explorer. */
    prefillPath?: string;
    /** Passed by callers that already hold it, so the header is right before the fetch returns. */
    connectionName?: string;
}

function scopeModesFor(noun: 'bucket' | 'container'): { value: 'connection' | 'bucket' | 'folder'; label: string }[] {
    return [
        { value: 'connection', label: 'Whole connection' },
        { value: 'bucket', label: `A ${noun}` },
        { value: 'folder', label: 'A folder' },
    ];
}

@Component({
    selector: 'app-manage-access',
    standalone: true,
    imports: [CommonModule, FormsModule, ReactiveFormsModule, ButtonModule, InputTextModule,
        InputGroupModule, InputGroupAddonModule, SelectModule, SelectButtonModule,
        ConfirmDialogModule, ProgressSpinnerModule, DividerModule, ShareListComponent, RouterLink],
    // Its own instance, not SvModule's: ExplorerShellComponent renders a key-less
    // <p-confirmDialog> against the module instance, and a shared one would show the revoke
    // confirmation in both dialogs when Manage access is opened from the explorer.
    providers: [ConfirmationService],
    templateUrl: './manage-access.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['./manage-access.component.scss'],
})
export class ManageAccessComponent implements OnInit {

    private readonly config = inject<DynamicDialogConfig<ManageAccessData>>(DynamicDialogConfig, { optional: true });

    /** Given by a host that embeds this panel; otherwise the dialog's own data is read. */
    @Input() data?: ManageAccessData;
    /**
     * Inside the Share dialog, for one folder: the scope is that folder and nothing else, so the
     * connection picker and the scope controls go, the dialog header is the host's, and the list
     * shows only the people who can open this folder.
     */
    @Input() embedded = false;
    /** Inside the Share dialog (embedded or for a whole connection): the button joins its footer. */
    @HostBinding('class.in-share-dialog')
    @Input() inShareDialog = false;
    /** Embedded: how many people were invited to this folder, each time the list is read. */
    @Output() readonly invitedChange = new EventEmitter<number>();

    private get dialogData(): ManageAccessData {
        return this.data ?? this.config?.data ?? {};
    }


    /** Embedded, a long list shows its first rows and a filter; the Shared access page has everyone. */
    static readonly PREVIEW_PEOPLE = 5;
    /** The people the list covers: everyone on the connection, or, embedded, those who can open this folder. */
    visibleShares: ConnectionShare[] = [];
    /** The rows on screen: embedded, filtered by the search box and cut to a preview until "Show all". */
    listedShares: ConnectionShare[] = [];
    private _peopleFilter = '';
    private _showAllPeople = false;
    private _shares: ConnectionShare[] = [];
    private readonly shareService = inject(ConnectionShareService);
    private readonly connectionService = inject(DynamicS3ConnectionService);
    private readonly accountService = inject(AccountService);
    private readonly confirmationService = inject(ConfirmationService);
    private readonly fb = inject(FormBuilder);
    private readonly serverFeatures = inject(ServerFeatures);

    /** A recipient's own AI service may read a shared connection without asking the owner, so the owner is told. */
    get assistantNoteShown(): boolean {
        return this.serverFeatures.shown('assistant');
    }

    @ViewChild('emailInput') emailInput?: ElementRef<HTMLInputElement>;

    readonly levelOptions = LEVEL_OPTIONS;

    get shares(): ConnectionShare[] { return this._shares; }
    set shares(shares: ConnectionShare[]) { this._shares = shares; this.refreshPeople(); }

    get peopleFilter(): string { return this._peopleFilter; }
    set peopleFilter(filter: string) { this._peopleFilter = filter; this.refreshPeople(); }

    get showAllPeople(): boolean { return this._showAllPeople; }
    set showAllPeople(all: boolean) { this._showAllPeople = all; this.refreshPeople(); }

    loading = true;
    loadFailed = false;
    reloading = false;
    actionFailed = false;
    submitting = false;
    submitFailure: 'transport' | 'rateLimited' | 'rejected' | null = null;
    alreadyHasAccess = false;
    readonly busyShareIds = new Set<string>();
    lastGranted: string | null = null;
    highlightShareId: string | null = null;
    loadedOnce = false;
    identityReady = false;
    /** The connection's own scope is settled, so `scopeMode` is no longer the untouched default. */
    connectionReady = false;
    connectionUnreadable = false;

    /** The one connection everything below is scoped to. Never read `config.data.connectionId`. */
    selectedConnectionId?: string;
    ownedConnections: Connection[] = [];
    /** Why the picker is empty: nothing owned at all, or only connections stored on this device,
     *  which have no account record to grant against — moving one there is the fix, not creating one. */
    emptyPicker: 'none' | 'device-only' | null = null;
    connectionsFailed = false;

    scopeMode: 'connection' | 'bucket' | 'folder' = 'connection';
    bucket = '';
    prefix = '';
    buckets: string[] = [];
    bucketsUnavailable = false;
    scopeError: string | null = null;

    scopeModes = scopeModesFor('bucket');

    connector?: ConnectorId;
    scheme = schemeFor(undefined);
    rootNoun = rootNoun(undefined);

    private setConnector(connector: ConnectorId | undefined): void {
        this.connector = connector;
        this.scheme = schemeFor(connector);
        this.rootNoun = rootNoun(connector);
        this.scopeModes = scopeModesFor(this.rootNoun);
    }

    private scopeLabel(share: ConnectionShare): string {
        return shareScopeLabel(share, this.connector);
    }

    private ownEmail = '';
    private reloadGeneration = 0;
    // Not an id check: the same connection can be in flight twice (a 5xx retries for ~30s),
    // and the abandoned one's late answer carries the id that is selected again.
    private connectionGeneration = 0;

    readonly form = this.fb.nonNullable.group({
        recipientEmail: ['', [Validators.required, Validators.email, Validators.maxLength(255),
            (c: AbstractControl) => this.selfShareValidator(c)]],
        permission: ['READ' as AccessLevel, Validators.required],
        history: ['NONE' as HistoryAccess],
    });

    readonly purgeConsequence = HISTORY_PURGE_CONSEQUENCE;
    readonly uploadOnlyHistoryReason = HISTORY_UPLOAD_ONLY_REASON;
    /** The History choices for the level picked, rebuilt only when the level changes. */
    historyChoices = historyOptions('READ');

    /**
     * The History select shows once this backend is known to take a share's history: its install
     * config says so (so a connection's first invite has it too), a row of this list names it, or
     * any share answer this session did. An older backend does none of these, and then no history
     * is sent at all.
     */
    get historyShown(): boolean {
        return keepsHistory(this.connector) && (!!this.serverFeatures.servesShareHistory()
            || carriesHistory(this._shares) || !!this.shareService.servesHistory());
    }

    /** The history a grant sends: none at all for a backend that does not know it. */
    private get historyToSend(): HistoryAccess | undefined {
        if (!this.historyShown) return undefined;
        const { permission, history } = this.form.getRawValue();
        return clampHistory(permission, history);
    }

    /** Leading slashes and nothing else — deliberately no trim. The server applies this same
     *  anchored strip and no other normalisation, so anything extra here is a divergence the
     *  upsert confirm cannot see, and an S3 key may legitimately begin with a space. */
    private get normalizedPrefix(): string {
        return this.prefix.replace(/^\/+/, '');
    }

    /** The `bucket/prefix/` string the request is built from. Empty ONLY for a whole-connection
     *  share — an unpicked bucket is an error, not "everything". */
    get pathValue(): string {
        if (this.scopeMode === 'connection') return '';
        return this.scopeMode === 'folder' && this.normalizedPrefix
            ? `${this.bucket}/${this.normalizedPrefix}` : this.bucket;
    }

    /** Also the Share button's gate. The upsert check reads `shares` and the scope, so nothing
     *  may submit while either is still unsettled or being rewritten. */
    get canSubmit(): boolean {
        return !this.submitting && !this.form.invalid && this.identityReady && this.connectionReady
            && !!this.selectedConnectionId && this.loadedOnce && !this.loadFailed && !this.reloading
            && this.busyShareIds.size === 0;
    }

    get levelCaption(): string {
        const where = this.pathValue ? this.scheme + this.pathValue : `every ${this.rootNoun} on this connection`;
        const what: Record<AccessLevel, string> = {
            READ: `They can browse and download ${where}. They can't upload, delete or share it on.`,
            WRITE_ONLY: `They can add files to ${where}. They can't see, open, replace or delete what is there, or share it.`,
            WRITE: `They can browse, download and upload in ${where}. They can't delete or share it on.`,
            FULL: `They can browse, download, upload, move and delete in ${where}. They can't share it on.`,
        };
        return what[this.form.controls.permission.value];
    }

    /**
     * What the typed person ends up with here when a grant they already hold above this place
     * reaches it too: the levels add up, so Read only above and Upload only here make Read and
     * write. Empty when they hold nothing above, or when the result is the level picked.
     */
    get mergeNote(): string {
        const email = (this.form.controls.recipientEmail.value ?? '').trim().toLowerCase();
        const permission = this.form.controls.permission.value;
        if (!email || !permission || this.scopeInvalid()) return '';
        const path = this.pathValue;
        const key = scopeKey(path);
        const { bucket, prefix } = parseBucketPath(path);
        const folder = addTrailingSlashIfStringIsNotEmpty(prefix);
        const above = this.shares.filter(share => share.recipientEmail.trim().toLowerCase() === email
            && scopeKeyOf(share) !== key && (path ? shareReaches(share, bucket, folder) : !share.bucket));
        if (!above.length) return '';
        const result = above.reduce((level, share) => strongerLevel(level, share.permission), permission);
        if (result === permission) return '';
        const held = above.find(share => share.permission !== permission) ?? above[0];
        return `They already have ${levelLabel(held.permission)} on ${this.scopeLabel(held)}, `
            + `so here they will have ${levelLabel(result)}.`;
    }

    /** Only a caller that named no connection gets to change it. */
    get picksConnection(): boolean {
        return !this.dialogData.connectionId;
    }

    get hiddenPeople(): number {
        return this.embedded && !this._peopleFilter.trim() && !this._showAllPeople
            ? Math.max(0, this.visibleShares.length - ManageAccessComponent.PREVIEW_PEOPLE) : 0;
    }

    get offersPeopleFilter(): boolean {
        return this.embedded && this.visibleShares.length > ManageAccessComponent.PREVIEW_PEOPLE;
    }

    /** Worked out when the list, the filter or "Show all" change, never per change-detection pass. */
    private refreshPeople(): void {
        if (!this.embedded || this.scopeMode === 'connection') {
            this.visibleShares = this._shares;
            this.listedShares = this._shares;
            return;
        }
        const { bucket, prefix } = parseBucketPath(this.pathValue);
        const folder = addTrailingSlashIfStringIsNotEmpty(prefix);
        this.visibleShares = this._shares.filter(share => shareReaches(share, bucket, folder));
        const needle = this._peopleFilter.trim().toLowerCase();
        const matching = needle
            ? this.visibleShares.filter(s => s.recipientEmail.toLowerCase().includes(needle))
            : this.visibleShares;
        this.listedShares = needle || this._showAllPeople ? matching : matching.slice(0, ManageAccessComponent.PREVIEW_PEOPLE);
    }

    ngOnInit(): void {
        // A lowered level lowers its history with it, as the backend does: Full's purge becomes
        // Read and write's See, and Upload only holds none.
        this.form.controls.permission.valueChanges.subscribe(level => {
            if (!level) return;
            this.historyChoices = historyOptions(level);
            const clamped = clampHistory(level, this.form.controls.history.value);
            if (clamped !== this.form.controls.history.value) this.form.controls.history.setValue(clamped);
        });
        const { connectionId, prefillPath } = this.dialogData;
        // Outside the fetch: the folder the owner right-clicked is already in hand, and a failed
        // connection lookup must not silently drop them back to "Whole connection".
        if (prefillPath) {
            const parsed = parseBucketPath(prefillPath);
            this.scopeMode = parsed.prefix ? 'folder' : 'bucket';
            this.bucket = parsed.bucket;
            this.prefix = parsed.prefix;
        }
        // The server rejects a self-share with a 400 that carries no message, so the address is
        // the one thing worth a round trip to pre-empt.
        this.accountService.getAccountData().subscribe({
            next: account => {
                this.ownEmail = (account?.email ?? '').toLowerCase();
                this.identityReady = true;
                this.form.controls.recipientEmail.updateValueAndValidity();
            },
            // Better a self-share the server rejects than a Share button that never enables.
            error: () => this.identityReady = true,
        });
        if (connectionId) {
            this.openConnection(connectionId);
        } else {
            this.loading = false;
            this.loadOwnedConnections();
        }
    }

    onConnectionChange(connectionId: string): void {
        if (connectionId === this.selectedConnectionId) return;
        this.resetConnectionState();
        this.openConnection(connectionId);
    }

    loadBuckets(): void {
        const generation = this.connectionGeneration;
        this.connectionService.getBuckets(this.selectedConnectionId).subscribe({
            next: buckets => {
                if (generation !== this.connectionGeneration) return;
                this.buckets = buckets; this.bucketsUnavailable = false;
            },
            // Credentials that cannot ListAllMyBuckets are normal, not exceptional. Degrade to a
            // typed bucket rather than making the connection unshareable.
            error: () => {
                if (generation !== this.connectionGeneration) return;
                this.bucketsUnavailable = true;
            },
        });
    }

    private openConnection(connectionId: string): void {
        this.selectedConnectionId = connectionId;
        const generation = ++this.connectionGeneration;
        const prefillPath = this.dialogData.prefillPath;
        this.connectionService.getConnection(connectionId).subscribe({
            next: connection => {
                if (generation !== this.connectionGeneration) return;
                this.setHeader(connection.connectionName);
                this.setConnector(connection.connector);
                if (!prefillPath && connection.bucketPath) {
                    // A scoped connection can only usefully share inside its own scope. Keeping
                    // the prefix matters: defaulting media/team/ to the media bucket would offer
                    // more than the owner's own credentials reach.
                    const scope = parseBucketPath(connection.bucketPath);
                    this.scopeMode = scope.prefix ? 'folder' : 'bucket';
                    this.bucket = scope.bucket;
                    this.prefix = scope.prefix;
                }
                this.connectionReady = true;
                this.connectionUnreadable = false;
                // Embedded, the scope is fixed to one folder: no bucket picker to fill.
                if (!this.embedded) this.loadBuckets();
            },
            error: () => {
                if (generation !== this.connectionGeneration) return;
                // No connection means no bucket list either, and an empty picker with no typed
                // fallback is a dead end.
                this.bucketsUnavailable = true;
                // Only a scope the caller supplied survives the failure. Sharing on the untouched
                // 'connection' default would grant every bucket of a connection we could not read.
                this.connectionReady = !!prefillPath;
                this.connectionUnreadable = !prefillPath;
            },
        });
        this.reload();
    }

    private loadOwnedConnections(): void {
        this.connectionService.listConnections().subscribe({
            // `owned` is response-only and absent wherever the caller is the only possible owner,
            // so `=== true` would offer an empty picker on every one of those paths.
            next: ({ connections, accountFailed }) => {
                // The extension lists this device alone when the account cannot be read. Every
                // shareable connection lives there, so that is a failure, not an empty account.
                if (accountFailed) {
                    this.connectionsFailed = true;
                    return;
                }
                // Only storage the backend reads can be granted. The extension lists device
                // connections beside the account's, and those have no record to grant against.
                this.ownedConnections = connections.filter(isShareableConnection);
                const ownsStorage = connections.some(c => isObjectStorage(c) && c.owned !== false);
                this.emptyPicker = this.ownedConnections.length > 0 ? null : ownsStorage ? 'device-only' : 'none';
            },
            error: () => this.connectionsFailed = true,
        });
    }

    /** None of this belongs to the connection being switched to, and `shares` least of all: the
     *  upsert match carries no connection id, so a stale row there silently changes the wrong grant. */
    private resetConnectionState(): void {
        this.setHeader();
        this.connectionReady = false;
        this.connectionUnreadable = false;
        this.buckets = [];
        this.bucketsUnavailable = false;
        this.scopeMode = 'connection';
        this.bucket = '';
        this.prefix = '';
        this.scopeError = null;
        this.shares = [];
        this.loadedOnce = false;
        this.loading = true;
        this.loadFailed = false;
        this.alreadyHasAccess = false;
        this.lastGranted = null;
        this.highlightShareId = null;
        this.submitFailure = null;
        this.actionFailed = false;
        this.busyShareIds.clear();
    }

    private setHeader(connectionName?: string): void {
        if (this.embedded || !this.config) return;
        this.config.header = connectionName ? `Share “${connectionName}”` : 'Share connection';
    }

    reload(): void {
        if (!this.selectedConnectionId) return;
        // The list GET is retried for ~30s on a 5xx, long enough for a newer reload to land
        // first; without this its late failure would blank a list that already rendered.
        const generation = ++this.reloadGeneration;
        // Only the first load shows a spinner. A refresh after an edit keeps the rows on screen,
        // so the list does not collapse and lose the reader's place.
        this.loading = !this.loadedOnce;
        this.reloading = true;
        this.shareService.list(this.selectedConnectionId).subscribe({
            next: shares => {
                if (generation !== this.reloadGeneration) return;
                this.shares = shares; this.loading = false; this.loadedOnce = true;
                this.reloading = false; this.loadFailed = false;
                if (this.embedded) { this.invitedChange.emit(this.visibleShares.filter(isInvite).length); }
            },
            // Not the empty state: telling an owner nobody has access because a fetch failed
            // reads as "the grants are gone".
            error: () => {
                if (generation !== this.reloadGeneration) return;
                this.shares = []; this.loading = false; this.loadFailed = true;
                this.reloading = false;
            },
        });
    }

    submit(): void {
        if (!this.canSubmit) {
            this.form.markAllAsTouched();
            return;
        }
        this.alreadyHasAccess = false;
        this.lastGranted = null;
        this.highlightShareId = null;
        this.submitFailure = null;
        this.scopeError = this.scopeInvalid();
        if (this.scopeError) return;
        const { recipientEmail, permission } = this.form.getRawValue();
        const history = this.historyToSend;
        const path = this.pathValue;

        // The server upserts on (connection, recipient, bucket, prefix): re-granting a scope
        // someone already holds changes their level. Match the way the server does — address
        // lower-cased, scope canonicalised — or the demotion happens silently.
        const email = recipientEmail.trim().toLowerCase();
        const key = scopeKey(path);
        const existing = this.shares.find(s =>
            s.recipientEmail.trim().toLowerCase() === email && scopeKeyOf(s) === key);

        const existingHistory = clampHistory(existing?.permission ?? permission, existing?.history);
        const sameHistory = history === undefined || existingHistory === history;
        if (existing && existing.permission === permission && sameHistory) {
            this.alreadyHasAccess = true;
            return;
        }
        if (existing && existing.permission === permission) {
            this.confirmationService.confirm({
                header: 'Change existing access?',
                icon: 'pi pi-exclamation-triangle',
                message: `${existing.recipientEmail} already has “${levelLabel(permission)}” on `
                    + `${this.scopeLabel(existing)} with “${historyLabel(permission, existingHistory)}”. `
                    + `Sharing again with “${historyLabel(permission, history)}” will replace it.`,
                acceptLabel: 'Change history',
                accept: () => this.grant(recipientEmail, path, permission, history),
            });
            return;
        }
        if (existing) {
            // An untouched History keeps what the share has, as far as the new level allows.
            const sent = history === undefined || this.form.controls.history.dirty
                ? history
                : clampHistory(permission, existing.history);
            const keptHistory = clampHistory(permission, existing.history);
            const historyNote = sent === undefined || sent === keptHistory
                ? ''
                : ` Its history changes to “${historyLabel(permission, sent)}”.`;
            this.confirmationService.confirm({
                header: 'Change existing access?',
                icon: 'pi pi-exclamation-triangle',
                message: `${existing.recipientEmail} already has “${levelLabel(existing.permission)}” on `
                    + `${this.scopeLabel(existing)}. Sharing again with “${levelLabel(permission)}” will replace it.`
                    + historyNote,
                acceptLabel: `Change to ${levelLabel(permission)}`,
                accept: () => this.grant(recipientEmail, path, permission, sent),
            });
            return;
        }
        this.grant(recipientEmail, path, permission, history);
    }

    private grant(recipientEmail: string, path: string, permission: AccessLevel, history?: HistoryAccess): void {
        this.submitting = true;
        this.actionFailed = false;
        const generation = this.connectionGeneration;
        this.shareService.grant(buildShareRequest(this.selectedConnectionId, recipientEmail, path, permission, history))
            .subscribe({
                next: granted => {
                    // Cleared before the guard: a switch mid-flight must not wedge the button.
                    this.submitting = false;
                    if (generation !== this.connectionGeneration) return;
                    this.lastGranted = `Shared ${path ? this.scheme + path : 'the whole connection'} `
                        + `with ${recipientEmail} (${levelLabel(permission).toLowerCase()}).`
                        + (granted?.invitationEmailWithheld
                            ? ' The invitation email was not sent: the daily email limit is reached.'
                            : '');
                    this.highlightShareId = granted?.shareId ?? null;
                    // reset() clears value, dirty AND touched. patchValue leaves dirty set, and
                    // PrimeNG's theme paints .ng-dirty.ng-invalid — a red field after a success.
                    this.form.controls.recipientEmail.reset('');
                    this.emailInput?.nativeElement.focus();
                    this.reload();
                },
                error: (err: { status?: number }) => {
                    this.submitting = false;
                    if (generation !== this.connectionGeneration) return;
                    const status = err?.status ?? 0;
                    this.submitFailure = status === 0 || status >= 500 ? 'transport'
                        : status === 429 ? 'rateLimited' : 'rejected';
                },
            });
    }

    /** A row that names its history sends it lowered to the new level, so the PUT says what the row will hold. */
    changePermission(share: ConnectionShare, permission: AccessLevel): void {
        this.rowAction(share, this.shareService.updatePermission(
            share.shareId, permission, historyAtLevel(permission, share.history)));
    }

    changeHistory(share: ConnectionShare, history: HistoryAccess): void {
        this.rowAction(share, this.shareService.updatePermission(share.shareId, share.permission, history));
    }

    revoke(share: ConnectionShare): void {
        this.confirmationService.confirm({
            header: 'Revoke access',
            message: `This revokes ${share.recipientEmail}'s grant to ${this.scopeLabel(share)}. This cannot be undone.`,
            icon: 'pi pi-exclamation-triangle',
            accept: () => this.rowAction(share, this.shareService.revoke(share.shareId), revokeSucceeded),
        });
    }

    resend(share: ConnectionShare): void {
        // The daily email limit: the reloaded row says when it lifts, and the share is untouched.
        this.rowAction(share, this.shareService.notify(share.shareId), isInvitationResendLimit);
    }

    private rowAction(share: ConnectionShare, request$: Observable<unknown>,
                      succeeded: (err: { status?: number }) => boolean = () => false): void {
        this.actionFailed = false;
        // A row edit can contradict any of these outright — revoking the person the banner names
        // leaves "Shared … with bob@…", or "they already have exactly this access", standing over
        // a list that no longer holds bob.
        this.lastGranted = null;
        this.highlightShareId = null;
        this.alreadyHasAccess = false;
        this.submitFailure = null;
        this.busyShareIds.add(share.shareId);
        const generation = this.connectionGeneration;
        const finish = (failed: boolean) => {
            this.busyShareIds.delete(share.shareId);
            // Only the banner is scoped to the connection that started this; reload() carries
            // its own generation, and skipping it would strand the row it just changed.
            if (failed && generation === this.connectionGeneration) this.actionFailed = true;
            this.reload();
        };
        request$.subscribe({ next: () => finish(false), error: err => finish(!succeeded(err)) });
    }

    private scopeInvalid(): string | null {
        if (this.scopeMode === 'connection') return null;
        // Whitespace is not a bucket: parseBucketPath reads it as none at all.
        if (!this.bucket.trim()) return `Choose a ${this.rootNoun}.`;
        // A typed `/` makes pathValue `//folder/`, which parses to the bucket `folder`.
        if (this.bucket.includes('/')) return `A ${this.rootNoun} name cannot contain a slash.`;
        // trim() only decides whether anything was typed; it never builds the value.
        // The check may normalise freely; the value may not. `/` and ` /` both mean "no folder",
        // and a grant on a folder named " " would sit there forever unnoticed.
        // parseBucketPath trims the whole path, so a trailing space would be dropped on the way
        // to the wire and grant the folder that contains the one that was typed.
        if (this.scopeMode === 'folder' && this.normalizedPrefix !== this.normalizedPrefix.trimEnd()) {
            return 'Remove the space at the end of the folder.';
        }
        if (this.scopeMode === 'folder' && !this.normalizedPrefix.trim().replace(/^\/+/, '')) {
            return `Enter the folder, or share the whole ${this.rootNoun}.`;
        }
        const path = this.pathValue;
        const refused = bucketPathValidator({ value: path } as AbstractControl);
        if (refused && !(refused['bucketName'] && this.connector === 'azure' && isSystemContainer(this.bucket))) {
            return `That is not a valid ${this.rootNoun} path. Use lowercase ${this.rootNoun}/prefix/.`;
        }
        if (normalizedPrefixLength(path) > MAX_KEY_PREFIX_LENGTH) return 'That path is too long.';
        return null;
    }

    private selfShareValidator(control: AbstractControl): ValidationErrors | null {
        const value = (control.value ?? '').toString().trim().toLowerCase();
        return value && this.ownEmail && value === this.ownEmail ? { selfShare: true } : null;
    }
}

