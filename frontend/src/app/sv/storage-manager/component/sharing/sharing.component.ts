import { IconFieldModule } from 'primeng/iconfield';
import { InputIconModule } from 'primeng/inputicon';
import { isS3Connection } from '../../service/dto/connection';
import { Component, DestroyRef, OnDestroy, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Observable, catchError, distinctUntilChanged, forkJoin, map, of } from 'rxjs';
import { ConfirmationService } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { SelectModule } from 'primeng/select';
import { SelectButtonModule } from 'primeng/selectbutton';
import { InputTextModule } from 'primeng/inputtext';
import { MessageModule } from 'primeng/message';
import { SkeletonModule } from 'primeng/skeleton';
import { DynamicDialogRef } from 'primeng/dynamicdialog';
import { ManageAccessDialogService } from '../manage-access/manage-access-dialog.service';
import { AuthService } from '../../../../service/auth.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { localOnlyClient } from '../../../../service/target';
import { ShareListComponent, ShareRow } from '../manage-access/share-list.component';
import { ConnectionShareService } from '../../connectors/s3/backend/connection-share.service';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { AccessLevel, isInvitationResendLimit, revokeSucceeded } from '../../service/dto/connection-share';
import { clampHistory } from '../../common/access-level';
import { HistoryAccess } from '../../common/history-access';
import { McpTokenService } from '../../../common/service/mcp/mcp-token.service';
import { McpTokenPlacesService } from '../../../common/service/mcp/mcp-token-places.service';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { AiShareListComponent } from './ai-share-list.component';
import {
    AiShareRow, SHARING_TYPE_OPTIONS, SharingType, aiCountLabel, aiRemovePlaceMessage, aiRevokeMessage, filterAiShareRows, toAiShareRows,
} from './ai-share-row-model';
import {
    SharingConnectionOption, SharingRow, bulkRevokeFailureMessage, bulkRevokeMessage,
    filterSharingRows, grantScopeLabel, grantsLabel, sharingConnectionOptions, sharingCountLabel,
    toSharingRows,
} from './share-row-model';

@Component({
    selector: 'app-sharing',
    standalone: true,
    imports: [FormsModule, ButtonModule, ConfirmDialogModule, SelectModule, SelectButtonModule, InputTextModule, IconFieldModule,
        InputIconModule, MessageModule, SkeletonModule, ShareListComponent, AiShareListComponent],
    // Its own instance, not SvModule's: a shared one would make every other <p-confirmDialog>
    // on screen answer this page's confirm call and render the revoke prompt twice.
    providers: [ConfirmationService],
    templateUrl: './sharing.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['./sharing.component.scss']
})
export class SharingComponent implements OnInit, OnDestroy {

    rows: SharingRow[] = [];
    filteredRows: SharingRow[] = [];
    /** Places the user's own keys and apps reach, and others' keys on the user's connections.
     *  Empty when MCP is off or the keys could not be read: the page then lists people only. */
    aiRows: AiShareRow[] = [];
    filteredAiRows: AiShareRow[] = [];
    filterType: SharingType = 'all';
    readonly typeOptions = SHARING_TYPE_OPTIONS;
    readonly busyTokenIds = new Set<string>();
    /** What the table hands back, so only the ids are trusted; `selectedRows` resolves the rest. */
    selection: ShareRow[] = [];
    connectionOptions: SharingConnectionOption[] = [];
    filterText = '';
    filterConnectionId: string | null = null;
    loading = true;
    loadFailed = false;
    /** Grants live on the account, so a signed-out visitor is asked to sign in or create an
     *  account instead. Only a target with no login guard in front of this page can have one.
     *  Null until the first answer, so neither the list nor the invitation flashes up first. */
    signedIn: boolean | null = null;
    actionFailed = false;
    bulkFailure: string | null = null;
    bulkRevoking = false;
    readonly busyShareIds = new Set<string>();

    readonly skeletonRows = [1, 2, 3];

    private readonly manageAccess = inject(ManageAccessDialogService);
    private readonly shareService = inject(ConnectionShareService);
    private readonly connectionService = inject(DynamicS3ConnectionService);
    private readonly confirmationService = inject(ConfirmationService);
    private readonly destroyRef = inject(DestroyRef);
    private readonly router = inject(Router);
    private readonly route = inject(ActivatedRoute);
    private readonly auth = inject(AuthService);
    private readonly analytics = inject(AnalyticsService);
    private readonly mcpTokens = inject(McpTokenService);
    private readonly tokenPlaces = inject(McpTokenPlacesService);
    private readonly server = inject(ServerFeatures);
    private shareRef?: DynamicDialogRef;
    private generation = 0;
    /** A connection id off the URL is set before any data exists to check it against, so it has
     *  to survive the first load's reset until that load has had a chance to confirm it. */
    private connectionUnverified = false;

    ngOnInit(): void {
        const params = this.route.snapshot.queryParamMap;
        this.filterText = params.get('email') ?? '';
        this.filterConnectionId = params.get('connection') || null;
        this.filterType = SHARING_TYPE_OPTIONS.some(option => option.value === params.get('type'))
            ? params.get('type') as SharingType : 'all';
        this.connectionUnverified = this.filterConnectionId !== null;
        // The web shell's login guard has already answered, and asking its session again costs
        // round trips; a client token's answer is live.
        const signedIn$ = localOnlyClient() ? this.auth.signedIn$ : of(true);
        signedIn$
            .pipe(distinctUntilChanged(), takeUntilDestroyed(this.destroyRef))
            .subscribe(signedIn => {
                this.signedIn = signedIn;
                if (signedIn) {
                    this.load();
                    return;
                }
                // A request already in flight answers for an account nobody is signed in to.
                this.generation++;
                this.rows = [];
                this.filteredRows = [];
                this.aiRows = [];
                this.filteredAiRows = [];
                this.clearSelection();
                this.analytics.trackSignInPromptShown('sharing');
            });
    }

    signIn(): void {
        this.analytics.trackSignInPromptClicked('sharing');
        this.auth.login(this.router.url, 'sharing');
    }

    // DialogService has no ngOnDestroy, so an open dialog's mask outlives the route.
    ngOnDestroy(): void {
        this.shareRef?.close();
    }

    load(): void {
        this.loading = true;
        this.fetch();
    }

    get countLabel(): string {
        const people = sharingCountLabel(this.filteredRows.length, this.rows.length);
        const ai = aiCountLabel(this.filteredAiRows.length, this.aiRows.length);
        if (this.filterType === 'people') return people;
        if (this.filterType === 'ai') return ai;
        return this.aiRows.length ? `${people} · ${ai}` : people;
    }

    get showPeople(): boolean {
        return this.filterType !== 'ai' && this.filteredRows.length > 0;
    }

    get showAi(): boolean {
        return this.filterType !== 'people' && this.filteredAiRows.length > 0;
    }

    get anyRows(): boolean {
        return this.rows.length > 0 || this.aiRows.length > 0;
    }

    get selectionLabel(): string {
        return `${grantsLabel(this.selection.length)} selected`;
    }

    get revokeSelectedLabel(): string {
        return `Revoke ${grantsLabel(this.selection.length)}`;
    }

    get unknownConnection(): boolean {
        return !!this.filterConnectionId
            && !this.connectionOptions.some(option => option.value === this.filterConnectionId);
    }

    get unknownConnectionMessage(): string {
        return `Nothing is shared on the connection this link asks for (${this.filterConnectionId}).`
            + ' It may have been deleted, or nobody has access to it any more.';
    }

    setFilterText(text: string): void {
        this.filterText = text;
        this.refilter();
    }

    setFilterConnection(connectionId: string | null): void {
        this.filterConnectionId = connectionId;
        // Chosen here, so no longer the link's claim: the auto-clear below applies again.
        this.connectionUnverified = false;
        this.refilter();
    }

    // Dropping the connection filter is the point: offboarding needs every grant this person
    // holds, and a connection still selected would hide the ones on every other connection.
    selectPerson(recipientEmail: string): void {
        this.filterConnectionId = null;
        this.setFilterText(recipientEmail);
    }

    setFilterType(type: SharingType | null): void {
        // SelectButton hands back null when the pressed option is pressed again.
        this.filterType = type ?? 'all';
        this.refilter();
    }

    clearFilter(): void {
        this.filterText = '';
        this.filterConnectionId = null;
        this.filterType = 'all';
        this.refilter();
    }

    clearSelection(): void {
        this.selection = [];
    }

    // A selection carried across a filter change would let "Revoke 5 grants" act on rows the
    // reader can no longer see. Nothing on screen could say which, so the selection goes.
    private refilter(): void {
        this.clearSelection();
        this.applyFilter();
        this.syncUrl();
    }

    // replaceUrl, or every keystroke in the filter box is another entry to press Back through.
    private syncUrl(): void {
        void this.router.navigate([], {
            relativeTo: this.route,
            queryParams: {
                email: this.filterText.trim() || null,
                connection: this.filterConnectionId || null,
                type: this.filterType === 'all' ? null : this.filterType,
            },
            queryParamsHandling: 'merge',
            replaceUrl: true,
        });
    }

    private applyFilter(): void {
        this.filteredRows = filterSharingRows(this.rows,
            { text: this.filterText, connectionId: this.filterConnectionId });
        this.filteredAiRows = filterAiShareRows(this.aiRows,
            { text: this.filterText, connectionId: this.filterConnectionId });
        this.reconcileSelection();
    }

    /** Drops what a refresh took away. Held rows stay as they are — the table matches them to
     *  the replacements by `dataKey`, and `selectedRows` is what any action reads. */
    private reconcileSelection(): void {
        if (this.selection.length === 0) return;
        const visible = new Set(this.filteredRows.map(row => row.shareId));
        const kept = this.selection.filter(row => visible.has(row.shareId));
        if (kept.length !== this.selection.length) this.selection = kept;
    }

    /** Only ever rows the table is showing, so no action can reach a grant nobody was shown. */
    private get selectedRows(): SharingRow[] {
        const chosen = new Set(this.selection.map(row => row.shareId));
        return this.filteredRows.filter(row => chosen.has(row.shareId));
    }

    openShare(): void {
        this.shareRef = this.manageAccess.open({}, 'sharing_page');
        this.shareRef.onClose
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(() => this.load());
    }

    /** A row that names its history sends it lowered to the new level, so the PUT says what the row will hold. */
    changePermission(share: ShareRow, permission: AccessLevel): void {
        this.rowAction(this.busyShareIds, share.shareId, share.history === undefined
            ? this.shareService.updatePermission(share.shareId, permission)
            : this.shareService.updatePermission(share.shareId, permission, clampHistory(permission, share.history)));
    }

    changeHistory(share: ShareRow, history: HistoryAccess): void {
        this.rowAction(this.busyShareIds, share.shareId,
            this.shareService.updatePermission(share.shareId, share.permission, history));
    }

    revoke(share: ShareRow): void {
        this.confirmationService.confirm({
            header: 'Revoke access',
            message: `This revokes ${share.recipientEmail}'s grant to ${grantScopeLabel(share)}. This cannot be undone.`,
            icon: 'pi pi-exclamation-triangle',
            accept: () => this.rowAction(this.busyShareIds, share.shareId, this.shareService.revoke(share.shareId), revokeSucceeded),
        });
    }

    revokeSelected(): void {
        const rows = this.selectedRows;
        if (rows.length === 0) return;
        this.confirmationService.confirm({
            header: 'Revoke access',
            message: bulkRevokeMessage(rows),
            icon: 'pi pi-exclamation-triangle',
            acceptLabel: `Revoke ${grantsLabel(rows.length)}`,
            accept: () => this.bulkRevoke(rows),
        });
    }

    /** Every revoke is caught, so forkJoin reports all of them rather than dying on the first
     *  failure and losing the outcome of the rest. */
    private bulkRevoke(rows: SharingRow[]): void {
        this.actionFailed = false;
        this.bulkFailure = null;
        this.bulkRevoking = true;
        for (const row of rows) this.busyShareIds.add(row.shareId);

        forkJoin(rows.map(row => this.shareService.revoke(row.shareId).pipe(
            map(() => ({ row, revoked: true })),
            catchError((err: { status?: number }) => of({ row, revoked: revokeSucceeded(err) })),
        )))
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(results => {
                for (const row of rows) this.busyShareIds.delete(row.shareId);
                this.bulkRevoking = false;
                this.clearSelection();
                const survived = results.filter(result => !result.revoked).map(result => result.row);
                if (survived.length > 0) this.bulkFailure = bulkRevokeFailureMessage(survived);
                this.fetch();
            });
    }

    /** The user's own key or app: revoking it ends it everywhere, not only at this place. */
    revokeAi(row: AiShareRow): void {
        if (!row.own) return;
        const app = row.kind === 'OAUTH';
        this.confirmationService.confirm({
            header: app ? `Disconnect ${row.name}?` : `Revoke ${row.name}?`,
            message: aiRevokeMessage(row),
            icon: 'pi pi-exclamation-triangle',
            acceptLabel: app ? 'Disconnect' : 'Revoke',
            // Already gone (404) is what was asked for, as for a grant.
            accept: () => this.rowAction(this.busyTokenIds, row.tokenId, this.mcpTokens.revoke(row.tokenId), revokeSucceeded),
        });
    }

    /** Takes one place off the user's own key or app, which keeps its other places. */
    removeAiPlace(row: AiShareRow): void {
        if (!row.own || !row.scopeId) return;
        this.confirmationService.confirm({
            header: `Remove this place from ${row.name}?`,
            message: aiRemovePlaceMessage(row),
            icon: 'pi pi-exclamation-triangle',
            acceptLabel: 'Remove',
            accept: () => this.rowAction(this.busyTokenIds, row.tokenId,
                this.mcpTokens.removeScope(row.tokenId, row.scopeId!), revokeSucceeded),
        });
    }

    resend(share: ShareRow): void {
        // The daily email limit: the reloaded row says when it lifts, and the share is untouched.
        this.rowAction(this.busyShareIds, share.shareId, this.shareService.notify(share.shareId), isInvitationResendLimit);
    }

    /** One row's request: the row is busy in `busy` under `id` until it settles, then the lists are read again. */
    private rowAction(busy: Set<string>, id: string, request$: Observable<unknown>,
                      succeeded: (err: { status?: number }) => boolean = () => false): void {
        this.actionFailed = false;
        this.bulkFailure = null;
        busy.add(id);
        const finish = (failed: boolean) => {
            busy.delete(id);
            if (failed) this.actionFailed = true;
            // Not load(): the skeleton would swap the whole table out on every row edit.
            this.fetch();
        };
        request$.pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({ next: () => finish(false), error: err => finish(!succeeded(err)) });
    }

    private fetch(): void {
        // Both GETs are retried for ~30s on a 5xx, so a load started later can land first.
        const generation = ++this.generation;
        this.loadFailed = false;
        forkJoin({
            shares: this.shareService.list(),
            connections: this.connectionService.getConnections(),
            keys: this.aiKeys(),
        })
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: ({ shares, connections, keys }) => {
                    if (generation !== this.generation) return;
                    const owned = connections.filter(isS3Connection);
                    this.rows = toSharingRows(shares, owned);
                    this.aiRows = keys ? toAiShareRows(keys.own, keys.others, owned) : [];
                    this.connectionOptions = sharingConnectionOptions([...this.rows, ...this.aiRows]);
                    // Revoking a connection's last grant takes it out of the list; left selected,
                    // it would filter to nothing with nothing on screen saying why.
                    if (this.connectionOptions.some(o => o.value === this.filterConnectionId)) {
                        this.connectionUnverified = false;
                    } else if (!this.connectionUnverified) {
                        this.filterConnectionId = null;
                        this.syncUrl();
                    }
                    this.applyFilter();
                    this.loading = false;
                },
                error: () => {
                    if (generation !== this.generation) return;
                    this.loading = false;
                    this.loadFailed = true;
                }
            });
    }

    /** The keys behind the AI apps rows; null, so people are still listed, when MCP is off or
     *  either list could not be read. */
    private aiKeys() {
        if (!this.server.shown('mcp')) return of(null);
        return forkJoin({ own: this.mcpTokens.list(), others: this.tokenPlaces.onMyConnections() })
            .pipe(catchError(() => of(null)));
    }
}
