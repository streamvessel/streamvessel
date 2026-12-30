import { Component, DestroyRef, inject, OnInit, ChangeDetectionStrategy, Type } from '@angular/core';
import { ProviderId } from '@stream-vessel/s3-endpoint-kit';
import { importSummary, readImportEntry } from '../../common/connection-import';
import { knownProvider } from '../../common/connection-provider';
import { knownWebDavProvider, WebDavProviderId } from '../../connectors/webdav/webdav-providers';
import { ConnectionTypeEnum, S3Connection } from "../../service/dto/S3Connection";
import { ConfirmationService, ConfirmEventType } from "primeng/api";
import { DialogService, DynamicDialogRef } from "primeng/dynamicdialog";
import { provideDialogService } from "../../../../service/app-dialog.service";
import { Connection, isAzureBlobConnection, isObjectStorage, isRecordingsConnection, isS3Connection, isShareableConnection, isWebDavConnection,
    RecordingsConnection, isBuiltIn, recordingsRevoked, userConnections } from '../../service/dto/connection';
import { DynamicS3ConnectionService } from "../../service/dynamic-s3-connection.service";
import { openConnectionDialog } from './connection-editor';
import { ActivatedRoute, Router } from '@angular/router';
import { AccountPanelState, AnalyticsService, DialogSource } from '../../../../service/analytics.service';
import { accessSeverity, levelLabel, MAX_SCOPE_BADGES, TagSeverity } from "../../common/access-level";
import { connectionKindChip, connectionTypeChip, marksConnectionKinds, marksConnectionTypes } from '../../common/connection-kind';
import { addable, appPlaces, canDeleteConnection, canEditConnection, connectionTypeOf } from '../../connectors/connection-types';
import { federatedErrorCode, federatedLockLabel, federatedLockReason, isFederated } from '../../common/federated-connection';
import { githubEnabled } from "../../../../service/github-enabled";
import { WebDavConnectionComponent } from "../webdav-connection/webdav-connection.component";
import { AzureBlobConnectionComponent } from "../azure-blob-connection/azure-blob-connection.component";
import { DialogGrants } from "../../common/dialog-grants";
import { GitHubConnectDialogService } from "../github-connect/github-connect-dialog.service";
import type { GitHubConnectData } from "../github-connect/github-connect.component";
import { ServerFeatures } from "../../../../service/server-config/server-features.service";
import { maintenanceAnywhere, maintenanceFor } from "../../../../service/maintenance-enabled";
import { turnedOffOnServer } from "../../connectors/connection-types";
import { recordingsProvider } from "../recordings-provider";
import { RecordingsConnectDialogService } from "../recordings-connect/recordings-connect-dialog.service";
import type { RecordingsConnectData, RecordingsConnectResult } from "../recordings-connect/recordings-connect.component";
import { RecordingsArchiveDialogService } from "../recordings-archive/recordings-archive-dialog.service";
import { ConnectionActivityDialogService } from "../connection-activity/connection-activity-dialog.service";
import { accountOfferable } from "../../../../service/login-availability";
import { AccountAccess, AuthService } from "../../../../service/auth.service";
import { AddConnectionAnswer, AddConnectionComponent, AddConnectionData } from "../add-connection/add-connection.component";
import { from, Observable, of, Subscription } from "rxjs";
import { distinctUntilChanged, finalize, tap } from "rxjs/operators";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ConnectionShareService } from "../../connectors/s3/backend/connection-share.service";
import { FeaturesService } from "../../../../service/features.service";
import { ShareDialogService } from "../../share/share-dialog.service";
import { aiAppsAvailable } from "../../share/share-options";
import { AccessLevel, PendingInvitation, SharedScope } from '../../service/dto/connection-share';
import { shareScopeLabel } from '../../common/share-scope';
import { schemeFor } from '../../connectors/connector-scheme';
import { HostAccessService } from '../../service/host-access.service';
import { S3StateService } from '../../service/s3-state.service';
import { OnboardingStateService } from '../../../../service/onboarding-state.service';
import { backendHostLabel, backendOriginPattern } from "../../../../service/backend-url";
import { PackagedOriginAccessService } from "../../../../service/packaged-origin-access.service";
import { ExplorerPanesService } from '../../service/explorer-panes.service';
import { AccountCopyLeftBehindError, PromoteConnectionService,
         UnreachableFromAccountError } from "../../service/promote-connection.service";
import { unsupportedForAccount } from "../../service/dto/account-capacity";
import { AppMessagesService } from "../../../../service/app-messages.service";
import { MessageService } from "primeng/api";
import { CORS_ERROR_TOAST_LIFE_MS, summarizeCorsOutcomes } from "../s3-connection/cors-status-display";
import { localOnlyClient, packagedApp } from '../../../../service/target';
import { ExposureSummary, MaintenanceResultStore, MaintenanceSummary } from '../../service/maintenance-result.store';
import { STALE_UPLOAD_DAYS } from '../../common/stale-upload';
import { EXPOSURE_BADGE, exposureSentence } from '../../common/exposure-wording';
import { EXPOSURE_SAVE_LIMIT, ExposureReport, MaintenanceService } from '../../service/maintenance.service';
import { isPublic } from '../../service/dto/bucket-exposure';
import { NEW_CONNECTION_FROM_MENU, NewConnectionRequests } from '../../service/new-connection-requests.service';

const REACH_ACCOUNT_REASON =
    'Stream Vessel needs access to its own backend to reach the connections on your account.';

export interface ScopeBadge {
    path: string;
    permission: AccessLevel;
}

type HostFormLook = { width?: string; styleClass?: string };

const AZURE_FORM_LOOK: HostFormLook = { width: 'min(600px, 95vw)', styleClass: 'sv-azure-dialog' };

@Component({
    selector: 'app-s3-connections',
    templateUrl: './s3-connections.component.html',
    styleUrls: ['./s3-connections.component.scss'],
    providers: [provideDialogService(), ConfirmationService],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class S3ConnectionsComponent implements OnInit {
    s3Connections: Connection[] = [];
    /** The device connections' ids, for the maintenance banner; null until the list is read. */
    deviceConnectionIds: string[] | null = null;
    ref: DynamicDialogRef;
    showLoadingSpinner: boolean = false;
    localOnly: boolean = localOnlyClient();
    signedIn = false;
    ownedConnections: Connection[] = [];
    sharedConnections: Connection[] = [];
    allConnections: Connection[] = [];
    deviceConnections: Connection[] = [];
    cloudConnections: Connection[] = [];
    private marksKinds = false;
    private marksTypes = false;
    pendingInvitations: PendingInvitation[] = [];
    private tabIndex = 0;
    // Derived from the data only on the first load, so accepting or declining while on
    // "Shared with me" does not snap the user back to "My connections".

    get activeTabIndex(): number {
        return this.tabIndex;
    }

    // p-tabs reports its value as string | number; every tab here is valued by its index.
    set activeTabIndex(index: number | string | undefined) {
        this.tabIndex = Number(index ?? 0);
        this.reportAccountPanel();
    }
    private readonly features = inject(FeaturesService);
    private readonly shareDialog = inject(ShareDialogService);
    private readonly server = inject(ServerFeatures);
    private readonly promoteService = inject(PromoteConnectionService);
    private readonly panes = inject(ExplorerPanesService, { optional: true });
    private readonly newConnectionRequests = inject(NewConnectionRequests);
    private readonly messages = inject(AppMessagesService);
    private readonly messageService = inject(MessageService);
    private readonly originAccess = inject(PackagedOriginAccessService);
    private readonly auth = inject(AuthService);
    private readonly githubDialog = inject(GitHubConnectDialogService);
    private readonly recordingsConnectDialog = inject(RecordingsConnectDialogService);
    private readonly recordingsArchiveDialog = inject(RecordingsArchiveDialogService);
    private readonly activityDialog = inject(ConnectionActivityDialogService);
    private readonly destroyRef = inject(DestroyRef);
    private authAccess: AccountAccess = 'signed-out';
    private accountUnreadable = false;
    private listingFailed = false;
    private reportedPanel: AccountPanelState | null = null;
    private signInBannerVisible = false;
    private bannerReported = false;

    /** 'unavailable' also covers an account the listing could not read, not only a failed check. */
    get accountAccess(): AccountAccess {
        const reachable = this.authAccess === 'ready' || this.authAccess === 'waiting';
        return reachable && this.accountUnreadable ? 'unavailable' : this.authAccess;
    }
    readonly kinds = ConnectionTypeEnum;
    private asking = false;
    private connecting = false;
    private promoting = new Set<string>();
    private halfMoved = new Set<string>();
    /** Read per use: the server's answer can arrive or change while the page is open. */
    get sharingEnabled(): boolean { return this.server.shown('sharing'); }
    get maintenanceEnabled(): boolean { return maintenanceAnywhere(this.server); }
    summaries: Record<string, MaintenanceSummary> = {};
    exposureSummaries: Record<string, ExposureSummary> = {};
    private readonly maintenanceStore = inject(MaintenanceResultStore);
    private readonly maintenanceService = inject(MaintenanceService);
    // One save-time exposure check per connection, if any, keyed by connection id — tracked so
    // `onDelete` can cancel the one for the connection being deleted (below); `takeUntilDestroyed`
    // alone only covers this component being torn down, not one row being removed while it stays
    // mounted. A Map, not a single slot: two saves can each have a check running at once (a
    // 25-bucket run takes minutes), and a single slot let the first go untracked the moment the
    // second started — deleting the first connection then let its check finish anyway and
    // re-create the `maintenance_exposure` record `remove()` had just dropped. `finalize` in
    // `checkExposureFor` drops each entry once its own run ends, by any means, so the map never
    // grows.
    private readonly exposureChecks = new Map<string, Subscription>();
    private readonly githubAvailable = githubEnabled(this.features);

    private recipients = new Map<string, string[]>();
    private countGeneration = 0;
    /** Held by every share call, not only the first: a dialog closing after sign-out would
     *  otherwise ask again for counts nobody is signed in to see. */
    private shareAccountReady = !packagedApp();
    private invitationGeneration = 0;
    readonly severity = accessSeverity;

    constructor(private s3ConnectionService: DynamicS3ConnectionService,
                private dialogService: DialogService,
                private confirmationService: ConfirmationService,
                private router: Router,
                private analyticsService: AnalyticsService,
                private route: ActivatedRoute,
                private shareService: ConnectionShareService,
                private stateService: S3StateService,
                private hostAccess: HostAccessService,
                private onboardingState: OnboardingStateService) {
    }

    /** Only where signed out is somewhere you can browse: on the web it is the login page. */
    get canSignIn(): boolean {
        return accountOfferable(this.features) && !this.signedIn;
    }

    /** The MCP page needs an account, so the link shows only where one can be had. */
    get aiAgentsLinkShown(): boolean {
        return aiAppsAvailable(this.features, this.server);
    }

    /** An account S3 or Azure connection, owned or shared with you: AI apps reach it through the backend. */
    offersAi(connection: Connection): boolean {
        return this.aiAgentsLinkShown && isObjectStorage(connection)
            && connection.type === ConnectionTypeEnum.cloud && !this.turnedOff(connection);
    }

    /**
     * One Share… per account S3 or Azure connection: yours to invite people to or give AI apps, or one
     * shared with you, which AI apps alone can be given. A device connection keeps its own button.
     */
    offersShare(connection: Connection): boolean {
        return this.canShareAccess(connection) || this.offersAi(connection);
    }

    /** The Share dialog on the connection, asking Where: the whole of it or one bucket. */
    onShare(connection: Connection): void {
        if (!isObjectStorage(connection) || !connection.connectionId) { return; }
        const owned = connection.owned !== false;
        const ref = this.shareDialog.openForConnection({
            connectionId: connection.connectionId,
            connectionName: connection.connectionName,
            owned,
            ...(connection.connector ? { connector: connection.connector } : {}),
            ...(connection.bucketPath ? { bucketPath: connection.bucketPath } : {}),
        });
        if (owned) {
            ref?.onClose.subscribe(() => {
                this.getConnections();
                this.loadShareCounts();
            });
        }
    }

    get showSignInBanner(): boolean {
        return this.canSignIn && this.signInBannerVisible && this.ownedConnections.length > 0;
    }

    signIn(): void {
        this.analyticsService.trackSignInPromptClicked('connections_banner');
        this.auth.login(this.router.url, 'connections_banner');
    }

    dismissSignInBanner(): void {
        this.analyticsService.trackSignInPromptDismissed('connections_banner', true);
        this.signInBannerVisible = false;
        void this.onboardingState.markConnectionsCtaDismissed();
    }

    get showTabs(): boolean { return this.sharedConnections.length > 0; }

    get showAllTabs(): boolean {
        return appPlaces(this.features).length > 1;
    }

    get showSharedTab(): boolean { return this.server.shown('receiveShares'); }

    get showInvitations(): boolean { return this.server.shown('receiveShares'); }

    /** The list, or its skeleton while the account is still being read. */
    get showAccountRows(): boolean {
        if (this.listingFailed) {
            return false;
        }
        return this.accountAccess === 'ready'
            || (this.accountAccess === 'waiting' && this.showLoadingSpinner);
    }

    /** What All is leaving out, or null when it is showing everything there is. */
    get allAccountNote(): string | null {
        switch (this.accountAccess) {
            case 'signed-out':
                return 'Connections on a Stream Vessel Cloud account are listed here too. Signing up is free.';
            case 'terms':
                return 'Accept the terms of service to see the connections on your account.';
            case 'unavailable':
                return 'Your account could not be reached, so its connections are not listed.';
            default:
                return null;
        }
    }

    get accountPanel(): { lead?: string; action?: string } | null {
        if (this.listingFailed) {
            return { lead: 'Your connections could not be loaded just now.', action: 'Try again' };
        }
        switch (this.accountAccess) {
            case 'signed-out':
                // No lead: the tab supplies its own, and the shared tab's is not about
                // cloud connections at all.
                return { action: 'Sign up free' };
            case 'terms':
                return {
                    lead: 'Your account is one step away: accept the terms of service and these connections appear here.',
                    action: 'Review the terms',
                };
            case 'unavailable':
                return {
                    lead: 'Your account could not be reached just now. Connections on this device are not affected.',
                    action: 'Try again',
                };
            default:
                return null;
        }
    }

    private get onAccountTab(): boolean {
        return this.showAllTabs && (this.tabIndex === 2 || (this.showSharedTab && this.tabIndex === this.sharedTabIndex));
    }

    /** The state behind the panel now on screen, or null when no panel is on screen. */
    private get visiblePanelState(): AccountPanelState | null {
        if (!this.onAccountTab || !this.accountPanel) {
            return null;
        }
        if (this.listingFailed) {
            return 'listing_failed';
        }
        return this.accountAccess === 'signed-out' ? 'signed_out' : this.accountAccess as AccountPanelState;
    }

    private reportAccountPanel(): void {
        const state = this.visiblePanelState;
        if (state === null) {
            this.reportedPanel = null;
            return;
        }
        if (state === this.reportedPanel) {
            return;
        }
        this.reportedPanel = state;
        this.analyticsService.trackAccountPanelShown(state);
    }

    /** The banner has only one on-screen state, unlike the account panel's several. */
    private reportSignInBanner(): void {
        if (!this.showSignInBanner) {
            this.bannerReported = false;
            return;
        }
        if (this.bannerReported) {
            return;
        }
        this.bannerReported = true;
        this.analyticsService.trackSignInPromptShown('connections_banner');
    }

    onAccountAction(): void {
        const state = this.visiblePanelState;
        if (state) {
            this.analyticsService.trackAccountPanelCtaClicked(state);
        }
        if (this.listingFailed) {
            this.getConnections();
            return;
        }
        if (this.accountAccess === 'terms' || this.accountAccess === 'unavailable') {
            this.repairAccount(this.accountAccess, 'connections_list');
            return;
        }
        this.auth.login(this.router.url, 'account_panel');
    }

    /** A missing host permission is what out of reach looks like, and listing again without it
     *  fails exactly as the first attempt did. */
    private reachAccount(andThen?: () => void): void {
        void this.originAccess
            .ensureOrigins(backendHostLabel(), [backendOriginPattern()], REACH_ACCOUNT_REASON)
            .then(granted => {
                if (!granted) {
                    return;
                }
                // Order matters: this puts the shared answer back into its waiting state, so
                // the listing below asks again instead of replaying the failure.
                this.auth.recheckAccountAccess();
                this.getConnections();
                andThen?.();
            }, err => this.messages.showError(err, 'Could not ask for permission'));
    }

    ngOnInit() {
        if (this.maintenanceEnabled) {
            void this.loadSummaries();
            this.maintenanceStore.changes$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => void this.loadSummaries());
        }
        this.auth.signedIn$.pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(signedIn => {
                this.signedIn = signedIn;
                this.reportSignInBanner();
            });
        // Through DestroyRef: navigating away with this read in flight would otherwise
        // record an impression for a banner that is no longer on screen.
        from(this.onboardingState.isConnectionsCtaDismissed())
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(dismissed => { this.signInBannerVisible = !dismissed; this.reportSignInBanner(); });
        if (this.showAllTabs) {
            this.auth.accountAccess$.pipe(takeUntilDestroyed(this.destroyRef))
                .subscribe(state => { this.authAccess = state; this.reportAccountPanel(); });
        }
        this.getConnections();
        this.shareAccount$().pipe(distinctUntilChanged(), takeUntilDestroyed(this.destroyRef))
            .subscribe(reachable => {
                this.shareAccountReady = reachable;
                if (reachable) {
                    this.loadShareCounts();
                    this.loadPendingInvitations();
                } else {
                    this.forgetShares();
                }
            });
        // The desktop menu's New connection: asked here while this page is up, else through
        // openDialog below.
        this.newConnectionRequests.asked$.pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(() => this.createNewConnection(NEW_CONNECTION_FROM_MENU));
        const query = this.route.snapshot.queryParamMap;
        if (query.get('openDialog') === 'true') {
            const source: DialogSource = query.get('source') === NEW_CONNECTION_FROM_MENU ? NEW_CONNECTION_FROM_MENU : 'welcome';
            if (query.get('connector') === 'webdav') {
                this.createWebDavConnection(source, knownWebDavProvider(query.get('provider')));
            } else {
                this.createNewConnection(source, undefined, knownProvider(query.get('provider')));
            }
            void this.router.navigate([], { queryParams: {}, replaceUrl: true });
        }
        // The invitation email links here: open on the shared connections, read once and erased
        // from the address like openDialog, so a reload or a later visit keeps the user's own tab.
        if (query.get('tab') === 'shared' && (!this.showAllTabs || this.showSharedTab)) {
            this.activeTabIndex = this.sharedTabIndex;
            void this.router.navigate([], { queryParams: {}, replaceUrl: true });
        }
    }

    /** "Shared with me": the second tab of the web layout, the fourth when every place shows. */
    private get sharedTabIndex(): number {
        return this.showAllTabs ? 3 : 1;
    }

    private async loadSummaries(): Promise<void> {
        [this.summaries, this.exposureSummaries] = await Promise.all([
            this.maintenanceStore.all(),
            this.maintenanceStore.allExposure(),
        ]);
    }

    /** The stale count when there is one, '?' when this device never checked, nothing when clean. */
    badgeOf(connection: Connection): { value: string; severity: 'danger' | 'secondary' } | null {
        const summary = this.summaries[connection.connectionId];
        if (!summary) {
            return { value: '?', severity: 'secondary' };
        }
        return summary.stale > 0 ? { value: String(summary.stale), severity: 'danger' } : null;
    }

    /** The badge is a glyph; this is the same reading in words, for a screen reader. */
    maintenanceLabel(connection: Connection): string {
        const badge = this.badgeOf(connection);
        if (!badge) {
            return 'Maintenance';
        }
        return badge.value === '?'
            ? 'Maintenance, not checked yet'
            : `Maintenance, ${badge.value} older than ${STALE_UPLOAD_DAYS} days`;
    }

    /** The public-bucket chip takes the bucket selector's colour for "Public". */
    readonly publicSeverity = EXPOSURE_BADGE.public.severity;

    /** The public-bucket count for the exposure chip, or null when there is nothing to show —
     *  a connection with none public, including one never checked, shows nothing here: the
     *  wrench's own '?' already says "not checked", and two question marks on one row would
     *  say it twice. Only the count the glyph itself renders — the sentence behind it
     *  (`exposureLabel`) reads the stored summary again rather than through this object, so
     *  there is exactly one composer of that sentence (`common/exposure-wording.ts`) and no
     *  second shape here that could drift from it. */
    exposureBadgeOf(connection: Connection): { count: number } | null {
        const summary = this.exposureSummaries[connection.connectionId];
        if (!summary || summary.publicBuckets.length === 0) {
            return null;
        }
        return { count: summary.publicBuckets.length };
    }

    /** The chip is a glyph; this is the same reading in words, for the tooltip and a screen
     *  reader's aria-label alike — `exposureSentence`, verbatim: the same `publicMessage` the
     *  Maintenance card's public-bucket paragraph renders, plus the capped run's `cappedNote`
     *  where the card puts it after the bucket-name list, since one attribute has nowhere else
     *  to put a second sentence. Never composed here: see `common/exposure-wording.ts` for why
     *  a bare `ofBuckets` denominator ("1 of 312 buckets can be read by anyone" on a 25-bucket
     *  capped run) was wrong here exactly as it was wrong there, twice. */
    exposureLabel(connection: Connection): string {
        const summary = this.exposureSummaries[connection.connectionId];
        return summary && summary.publicBuckets.length > 0 ? exposureSentence(summary) : '';
    }

    showMaintenance(connection: Connection): boolean {
        return maintenanceFor(this.server, connection.type === ConnectionTypeEnum.cloud)
            && connectionTypeOf(connection).maintenance && connection.owned !== false;
    }

    /** An account S3 or Azure connection the user owns: activity is about old versions. */
    offersActivity(connection: Connection): boolean {
        return isShareableConnection(connection) && !!connection.connectionId && !this.turnedOff(connection);
    }

    onActivity(connection: Connection): void {
        if (!this.offersActivity(connection)) { return; }
        this.activityDialog.open({ connectionId: connection.connectionId, connectionName: connection.connectionName });
    }

    onMaintenance(connection: Connection): void {
        void this.router.navigate(['maintenance'], { queryParams: { connection: connection.connectionId } });
    }

    /** How many of `rows` the user added or was given, leaving out This PC. */
    userCount(rows: readonly Connection[]): number {
        return userConnections(rows).length;
    }

    /**
     * Whether `rows` is This PC and nothing the user added: the list then opens on the This PC
     * card in place of the empty state and the table. Where the disk is not served there is no
     * built-in row, and the empty state stays.
     */
    startsWithThisPc(rows: readonly Connection[]): boolean {
        return !this.showLoadingSpinner && rows.length > 0 && this.userCount(rows) === 0;
    }

    /** The built-in connection among `rows`, which the first screen opens. */
    builtInOf(rows: readonly Connection[]): S3Connection {
        return rows.find(isBuiltIn) as S3Connection;
    }

    // `afterLoad` runs from inside `next:`, after every field below has been assigned — a
    // caller that needs the refreshed list (rather than the pre-refresh `this.s3Connections`)
    // must be handed it here, since this method itself returns void.
    getConnections(afterLoad?: (connections: Connection[]) => void) {
        this.showLoadingSpinner = true;
        this.accountUnreadable = false;
        this.listingFailed = false;
        // The panel this clears is gone from the screen; a failure after it is a new one.
        this.reportAccountPanel();
        this.s3ConnectionService.listConnections(true).subscribe({
            next: ({ connections: s3Connections, accountFailed }) => {
                this.accountUnreadable = accountFailed;
                this.showLoadingSpinner = false;
                this.reportAccountPanel();
                this.s3Connections = s3Connections;
                // The maintenance banner's: This PC has no bucket to maintain.
                this.deviceConnectionIds = userConnections(s3Connections)
                    .filter(c => c.type === ConnectionTypeEnum.local).map(c => c.connectionId);
                this.ownedConnections = s3Connections.filter(c => c.owned !== false);
                this.sharedConnections = s3Connections.filter(c => c.owned === false);
                this.allConnections = s3Connections;
                this.marksKinds = marksConnectionKinds(s3Connections);
                this.marksTypes = marksConnectionTypes(s3Connections);
                // Not `type === local`: the device store passes the field through from storage,
                // so a record saved before the field existed has none.
                this.deviceConnections = this.ownedConnections.filter(c => c.type !== ConnectionTypeEnum.cloud);
                this.cloudConnections = this.ownedConnections.filter(c => c.type === ConnectionTypeEnum.cloud);
                // An invitee who owns nothing would otherwise be greeted by "No connections yet".
                // Only ever moves TO the shared tab: selecting 0 here would drag a user back to
                // "My connections" on any refresh, including the one that follows accepting.
                if (!this.showAllTabs && this.userCount(this.ownedConnections) === 0 && this.sharedConnections.length > 0) {
                    this.activeTabIndex = this.sharedTabIndex;
                }
                afterLoad?.(s3Connections);
                this.reportSignInBanner();
            },
            error: (err) => {
                console.error('Error fetching connections:', err);
                this.showLoadingSpinner = false;
                this.listingFailed = true;
                this.reportAccountPanel();
            }
        });
    }

    /** Only while the list holds more than one kind — the picker draws the same
     *  chip under the same rule, and an all-cloud account would disagree otherwise. */
    kindChip(connection: Connection): string {
        return this.marksKinds ? connectionKindChip(connection) : '';
    }

    typeChip(connection: Connection): string {
        return this.marksTypes ? connectionTypeChip(connection) : '';
    }

    metaLine(connection: Connection): string {
        if (connection.owned === false) {
            return [`Shared by ${connection.ownerEmail}`, this.scopeLabel(connection)]
                .filter(part => part).join(' · ');
        }
        return [this.endpointOf(connection), this.accountOf(connection)]
            .filter(part => part).join(' · ');
    }

    private scopesOf(connection: Connection): SharedScope[] {
        return (isObjectStorage(connection) ? connection.scopes : undefined) ?? [];
    }

    /** Added by this user from someone's public link, rather than shared with them by email. */
    viaPublicLink(connection: Connection): boolean {
        return isObjectStorage(connection) && !!connection.scopes?.some(scope => scope.viaPublicLink);
    }

    scopeLabel(connection: Connection): string {
        const scopes = this.scopesOf(connection);
        if (scopes.length > 1) return `${scopes.length} folders`;
        return (isObjectStorage(connection) && this.placeOf(connection)) || 'Whole connection';
    }

    placeOf(connection: { bucketPath?: string } & Pick<Connection, 'connector'>): string {
        return connection.bucketPath ? schemeFor(connection.connector) + connection.bucketPath : '';
    }

    private scopePairs(connection: Connection): ScopeBadge[] {
        return this.scopesOf(connection).map(s => ({
            path: shareScopeLabel(s, connection.connector),
            permission: s.permission,
        }));
    }

    /** A level as every screen names it. */
    readonly levelName = levelLabel;

    accessLabel(connection: Connection): string {
        return this.mixedScopeLevels(connection) ? 'Mixed' : levelLabel(this.grantedLevel(connection));
    }

    accessLabelSeverity(connection: Connection): TagSeverity {
        // Not a point on the READ/WRITE/FULL scale, so not a colour from it.
        return this.mixedScopeLevels(connection) ? 'secondary' : this.severity(this.grantedLevel(connection));
    }

    /** `permission` is a maximum over the folders, so the folders answer whenever they agree. */
    private grantedLevel(connection: Connection): AccessLevel {
        return this.scopesOf(connection)[0]?.permission ?? connection.permission;
    }

    /** Shared with you to upload to and nothing else, wherever it reaches. */
    uploadOnly(connection: Connection): boolean {
        return connection.owned === false && !this.mixedScopeLevels(connection)
            && this.grantedLevel(connection) === 'WRITE_ONLY';
    }

    /** True only when one tag would misreport a scope. */
    mixedScopeLevels(connection: Connection): boolean {
        const levels = this.scopesOf(connection).map(s => s.permission);
        return new Set(levels).size > 1;
    }

    scopeBadges(connection: Connection): ScopeBadge[] {
        return this.scopePairs(connection).slice(0, MAX_SCOPE_BADGES);
    }

    scopeOverflow(connection: Connection): number {
        return Math.max(0, this.scopesOf(connection).length - MAX_SCOPE_BADGES);
    }

    scopeTooltip(connection: Connection): string {
        return this.scopePairs(connection)
            .map(p => `${p.path} — ${levelLabel(p.permission)}`)
            .join(' · ');
    }

    trackByPath(_index: number, badge: ScopeBadge): string {
        return badge.path;
    }

    /**
     * `place` limits the picker to that one place. A `provider` (a welcome page tile) has
     * already said S3, so with one place there is nothing left to ask and the S3 form opens
     * on that provider; otherwise the picker asks the place first.
     */
    createNewConnection(source: DialogSource = 'connections_list', place?: ConnectionTypeEnum, provider?: ProviderId) {
        // The answer takes a round trip and nothing on screen says so, so something else gets
        // pressed meanwhile — including the device tab's own button. PrimeNG answers a second
        // dialog of one component with null.
        if (this.asking) {
            return;
        }
        const onlyPlace = this.onlyPlace(place);
        if (onlyPlace && provider) {
            this.analyticsService.trackConnectionDialogOpened(source, 's3');
            this.openConnectionForm(onlyPlace, provider);
            return;
        }
        this.asking = true;
        if (onlyPlace) {
            this.openPicker(source, [onlyPlace]);
            return;
        }
        this.openPicker(source, [ConnectionTypeEnum.local, ConnectionTypeEnum.cloud], this.auth.accountAccess$, provider);
    }

    /**
     * WebDAV already chosen (the welcome page): its own dialog, on `server` when one was picked,
     * with nothing to ask, since it is saved only on the device. Where this app cannot save
     * one, the picker as usual.
     */
    createWebDavConnection(source: DialogSource, server?: WebDavProviderId): void {
        if (this.asking || !addable('webdav', this.server, appPlaces(this.features))) {
            this.createNewConnection(source);
            return;
        }
        this.analyticsService.trackConnectionDialogOpened(source, 'webdav');
        this.connectWebdav(server);
    }

    /** Where a new connection can go when there is one answer, or null when the picker must ask. */
    private onlyPlace(place?: ConnectionTypeEnum): ConnectionTypeEnum | null {
        if (place) {
            return place;
        }
        const places = appPlaces(this.features);
        return places.length === 1 ? places[0] : null;
    }

    /**
     * The form of a connector whose host the user names (WebDAV, Azure), for Connect and Edit alike. Its
     * own size rather than the shared `CONNECTION_DIALOG`: the S3 config's 720px leaves a form of
     * four fields stranded in white space.
     */
    private openHostForm(component: Type<unknown>, header: string, data: Record<string, unknown>,
                         look: HostFormLook = {}): Observable<unknown> {
        // Against a fresh listing, not this.s3Connections: a late grant can land long after
        // the close, and another tab may have saved a connection on that host meanwhile.
        const grants = new DialogGrants(origins => this.s3ConnectionService.listConnections(true)
            .subscribe({
                next: ({ connections }) => void this.hostAccess.releaseUnsaved(origins, connections),
                error: () => { /* untidy, not harmful: see HostAccessService.release */ },
            }));
        return this.dialogService.open(component, {
            header,
            modal: true,
            width: 'min(560px, 95vw)',
            baseZIndex: 10000,
            ...look,
            data: { grants, ...data },
        }).onClose.pipe(
            tap(saved => grants.closed(!!saved)),
            takeUntilDestroyed(this.destroyRef));
    }

    private connectHost(component: Type<unknown>, header: string, data: Record<string, unknown>,
                        look?: HostFormLook): void {
        if (this.connecting) {
            return;
        }
        this.connecting = true;
        this.openHostForm(component, header, data, look).subscribe(() => {
            this.connecting = false;
            this.getConnections();
        });
    }

    private editHost(component: Type<unknown>, header: string, connection: Connection,
                     data: Record<string, unknown> = {}, look?: HostFormLook): void {
        // The record as it was, captured before the dialog rewrites it.
        const before = { ...connection };
        this.openHostForm(component, header, { ...data, connection }, look).subscribe(saved => {
            // Only on a save, and fire-and-forget as on delete: an address that moved
            // leaves the old host granted otherwise. Against the REFRESHED list: the one
            // held now still has the edited record under its old address, which would
            // keep the old host forever. A cancelled edit gives back what its Test
            // took, in openHostForm.
            this.getConnections(saved
                ? connections => void this.hostAccess.releaseAfterEdit(before, connections)
                : undefined);
        });
    }

    private connectWebdav(server?: WebDavProviderId): void {
        this.connectHost(WebDavConnectionComponent, 'Connect WebDAV', server ? { provider: server } : {});
    }

    private connectAzure(place: ConnectionTypeEnum): void {
        this.connectHost(AzureBlobConnectionComponent, 'Connect Azure Blob Storage', { place }, AZURE_FORM_LOOK);
    }

    canReauthorizeGithub(connection: Connection): boolean {
        return this.githubAvailable && connection.connector === 'github' && connectionTypeOf(connection).reauthorizes
            && connection.owned !== false;
    }

    /** Sign in again, and Archive: both act on the owner's Zoom or Webex grant, which is never shared. */
    canManageRecordings(connection: Connection): connection is RecordingsConnection {
        return isRecordingsConnection(connection) && connection.owned !== false
            && this.server.shown(connection.connector);
    }

    turnedOff(connection: Connection): boolean {
        return turnedOffOnServer(this.server, connection);
    }

    recordingsNeedsSignIn(connection: Connection): boolean {
        return isRecordingsConnection(connection) && recordingsRevoked(connection);
    }

    recordingsSignInLabel(connection: Connection): string {
        const label = recordingsProvider(isRecordingsConnection(connection) ? connection.connector : undefined).label;
        return isRecordingsConnection(connection) && recordingsRevoked(connection)
            ? `${label} stopped accepting this connection: sign in again`
            : `Sign in to ${label} again`;
    }

    onReauthorizeRecordings(connection: Connection): void {
        if (!isRecordingsConnection(connection)) {
            return;
        }
        this.openRecordingsDialog({
            connector: connection.connector,
            connectionId: connection.connectionId,
            connectionName: connection.connectionName,
            grantKind: connection.grantKind,
        });
    }

    onArchiveRecordings(connection: Connection): void {
        if (isRecordingsConnection(connection)) {
            this.openRecordingsArchive(connection, this.s3Connections);
        }
    }

    /** The connect dialog of a recordings provider (Zoom, Webex), which `data.connector` names. */
    private openRecordingsDialog(data?: RecordingsConnectData): void {
        if (this.connecting) {
            return;
        }
        this.connecting = true;
        this.recordingsConnectDialog.open(data).onClose
            .pipe(takeUntilDestroyed(this.destroyRef)).subscribe((result?: RecordingsConnectResult) => {
                this.connecting = false;
                // The archive lists destinations from the refreshed connections.
                this.getConnections(result?.archive
                    ? connections => this.openRecordingsArchive(result.connection, connections)
                    : undefined);
            });
    }

    private openRecordingsArchive(connection: RecordingsConnection, connections: Connection[]): void {
        this.recordingsArchiveDialog.open({ connection, connections });
    }

    onReauthorizeGithub(connection: Connection): void {
        this.openGithubDialog({
            connectionId: connection.connectionId,
            connectionName: connection.connectionName,
        });
    }

    private openGithubDialog(connection?: GitHubConnectData): void {
        if (this.connecting) {
            return;
        }
        this.connecting = true;
        this.githubDialog.open(connection).onClose
            .pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
                this.connecting = false;
                this.getConnections();
            });
    }

    private openPicker(source: DialogSource, appPlaces: ConnectionTypeEnum[],
                       accountAccess$?: Observable<AccountAccess>, provider?: ProviderId) {
        const data: AddConnectionData = { appPlaces, accountAccess$, type: provider ? 's3' : undefined };
        const ref = this.dialogService.open(AddConnectionComponent, {
            header: 'Add connection',
            modal: true,
            width: 'min(560px, 95vw)',
            baseZIndex: 10000,
            // `asking` already stops a second picker; this lets one open while the last is closing.
            duplicate: true,
            data,
        });
        // PrimeNG refuses a second dialog of one component while the first is still closing,
        // and answers with null rather than a ref.
        if (!ref) {
            this.asking = false;
            return;
        }
        this.analyticsService.trackConnectionPickerOpened(source);
        ref.onClose.pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe((answer: AddConnectionAnswer | undefined) => {
                this.asking = false;
                switch (answer) {
                    case undefined: return;
                    case 'sign-in': this.auth.login(this.router.url, 'connection_kind_chooser'); return;
                    case 'terms':
                    case 'unavailable': this.repairAccount(answer, source, provider); return;
                }
                this.analyticsService.trackConnectionDialogOpened(source, answer.type);
                switch (answer.type) {
                    case 's3': this.openConnectionForm(answer.place, provider); return;
                    case 'webdav': this.connectWebdav(); return;
                    case 'azure': this.connectAzure(answer.place); return;
                    case 'github': this.openGithubDialog(); return;
                    case 'zoom': this.openRecordingsDialog({ connector: 'zoom' }); return;
                    case 'webex': this.openRecordingsDialog({ connector: 'webex' }); return;
                }
            });
    }

    /** The state comes from the answer: this component only tracks it where the account tabs
     *  are on. */
    private repairAccount(access: AccountAccess, source: DialogSource, provider?: ProviderId): void {
        if (access === 'terms') {
            void this.router.navigate(['/', 'my-profile']);
            return;
        }
        // Out of reach is not always a missing grant — a 500 reads the same — so ensureOrigins
        // can answer yes without showing anything. Ask again afterwards rather than leaving
        // someone who asked to make a connection looking at an unchanged screen.
        this.reachAccount(() => this.createNewConnection(source, undefined, provider));
    }

    /** `provider` is the one the form opens on, in place of its default. */
    private openConnectionForm(kind: ConnectionTypeEnum, provider?: ProviderId) {
        this.ref = openConnectionDialog(this.dialogService, kind, 'Create new connection', { provider });
        // A result means Save; Cancel and an error path close with none (see closeDialog on
        // both dialogs). Only a saved id is ever checked — never inferred from a before/after
        // diff of the listing, which cannot tell a cancelled edit from a saved one.
        this.ref.onClose.subscribe(result =>
            this.getConnections(result && (connections => this.checkExposureFor(result.connectionId, connections))));
    }

    onEdit(s3Connection: Connection) {
        // A signed-in connector (GitHub, Zoom, Webex) has nothing to edit, and must never reach the S3 form.
        if (!canEditConnection(s3Connection)) {
            return;
        }
        if (isAzureBlobConnection(s3Connection)) {
            this.editHost(AzureBlobConnectionComponent, 'Edit Azure Blob Storage connection', s3Connection,
                          { place: s3Connection.type }, AZURE_FORM_LOOK);
            return;
        }
        if (isWebDavConnection(s3Connection)) {
            this.editHost(WebDavConnectionComponent, 'Edit WebDAV connection', s3Connection);
            return;
        }
        this.ref = openConnectionDialog(this.dialogService, s3Connection.type, 'Edit connection parameters', { connection: s3Connection });
        this.ref.onClose.subscribe(result =>
            this.getConnections(result && (connections => this.checkExposureFor(result.connectionId, connections))));
    }

    /** The id `closeDialog` reported, looked up in the listing `getConnections` just refreshed
     *  — never in `this.s3Connections` before that assignment. Not found (deleted between save
     *  and refresh, or a share the viewer does not own) checks nothing, same as not looking.
     *  Gated on `maintenanceEnabled` like every other exposure surface (the chip, the wrench,
     *  the page guard) — this is the one save-time trigger, and running it with the flag off
     *  would fire backend calls, a GA4 event and a toast pointing at a page the guard refuses
     *  to show.
     *
     *  Every check this starts is tracked in `exposureChecks`, keyed by this connection's id,
     *  for the whole of its own run, and the entry is what bounds it — three ways, none of
     *  them alone sufficient: `takeUntilDestroyed` stops it when this *component* is torn down
     *  (navigating away from Connections mid-run); `onDelete` below stops the one entry whose
     *  key matches the connection being deleted, which `takeUntilDestroyed` cannot see, since
     *  this component stays mounted through a row delete; and `finalize` removes its own entry
     *  the moment the run ends by any means (a report, an error, either cancellation), so the
     *  map never grows and a finished run is never mistaken for one still in flight. A second
     *  save for the same connection while its first check is still running unsubscribes that
     *  first check before starting the new one — the map holds at most one entry per
     *  connection id, and the newer run is always the one left in it. Checks for two different
     *  connections are independent: starting, cancelling or finishing one never touches the
     *  other's entry. */
    private checkExposureFor(connectionId: string, connections: Connection[]): void {
        const connection = connections.find(c => c.connectionId === connectionId);
        // An account connection's check runs on the server, which can switch maintenance off.
        if (!connection || !isS3Connection(connection)
            || !maintenanceFor(this.server, connection.type === ConnectionTypeEnum.cloud)) {
            return;
        }
        const id = connection.connectionId;
        this.exposureChecks.get(id)?.unsubscribe();
        // The wrapper is created and registered before `checkExposure` is even called, and the
        // real subscription is `add`ed to it rather than assigned to it — a synchronous source
        // (every `of(...)`-backed test double) can run `finalize` before `.subscribe()` returns,
        // and a `const`/`let` holding the *inner* subscription would still be in its temporal
        // dead zone at that point. The wrapper has no such moment: it exists, and is already the
        // map's entry, before the subscribe call that might finalize synchronously even starts.
        const wrapper = new Subscription();
        this.exposureChecks.set(id, wrapper);
        wrapper.add(this.maintenanceService
            .checkExposure(connection, { limit: EXPOSURE_SAVE_LIMIT, trigger: 'save' })
            .pipe(
                takeUntilDestroyed(this.destroyRef),
                finalize(() => {
                    if (this.exposureChecks.get(id) === wrapper) {
                        this.exposureChecks.delete(id);
                    }
                }),
            )
            .subscribe(report => this.showExposureToast(report)));
    }

    /** Silent unless something is public — a toast on every save trains people to dismiss the
     *  one that matters — and silent on a `failure` report, same as the store write it mirrors.
     *  Reads `report.ofBuckets` off the single emission, never the store: `checkExposure`
     *  writing its summary before it emits is an implementation detail of that method, not a
     *  contract this caller may depend on, and the store may not hold this run's record yet
     *  (or ever, if the write itself failed) by the time this runs. */
    private showExposureToast(report: ExposureReport): void {
        if (report.failure) {
            return;
        }
        const publicBuckets = report.buckets.filter(isPublic).map(b => b.bucket);
        if (publicBuckets.length === 0) {
            return;
        }
        const shown = publicBuckets.slice(0, 3);
        const extra = publicBuckets.length - shown.length;
        const named = extra > 0 ? `${shown.join(', ')}, and ${extra} more` : shown.join(', ');
        let message = `${named} can be read by anyone.`;
        if (report.ofBuckets !== undefined) {
            message += ` Checked ${report.buckets.length} of ${report.ofBuckets} buckets`
                + ' — open Maintenance to check the rest.';
        }
        this.messages.showWarn(message);
    }

    isPromoting(connection: Connection): boolean {
        return this.promoting.has(connection.connectionId);
    }

    promoteTooltip(connection: Connection): string {
        const unsupported = isS3Connection(connection) ? unsupportedForAccount(connection) : [];
        return unsupported.length === 0
            ? 'Move to your account'
            : `Cannot move to your account: it uses ${unsupported.join(', ')}`;
    }

    movable(connection: Connection): boolean {
        return isS3Connection(connection) && unsupportedForAccount(connection).length === 0;
    }

    /** Dead for a connection the account cannot hold, one mid-move, and one already up there. */
    moveBlocked(connection: Connection): boolean {
        return !this.movable(connection)
            || this.isPromoting(connection)
            || this.halfMoved.has(connection.connectionId);
    }

    canPromote(connection: Connection): boolean {
        return this.showAllTabs
            && this.accountAccess === 'ready'
            && connection.owned !== false
            && isS3Connection(connection)
            && connection.type !== ConnectionTypeEnum.cloud;
    }

    onPromote(s3Connection: Connection) {
        if (!isS3Connection(s3Connection)) {
            return;
        }
        this.confirmMove(s3Connection, { header: 'Move to your account' });
    }

    /** The move onto the account behind a confirmation. `copy` is what each way in says around
     *  it; `afterMove` runs on the account copy once the move has succeeded. */
    private confirmMove(s3Connection: S3Connection,
                        copy: { header: string; lead?: string; refusal?: string; acceptLabel?: string },
                        afterMove?: (moved: S3Connection) => void) {
        // The Move button is disabled for both, but the share button leads here as well, and a
        // second promote is exactly the duplicate account copy `halfMoved` exists to prevent.
        if (this.isPromoting(s3Connection)) {
            return;
        }
        if (this.halfMoved.has(s3Connection.connectionId)) {
            this.messages.showWarn(`${s3Connection.connectionName} is already in your account; the copy on`
                + ' this device is still here. Delete it when you are ready.');
            return;
        }
        const unsupported = unsupportedForAccount(s3Connection);
        if (unsupported.length > 0) {
            this.messages.showWarn((copy.refusal ? `${copy.refusal} ` : '')
                + `${s3Connection.connectionName} cannot move to your account yet: it uses ${unsupported.join(', ')}.`);
            return;
        }
        // The in-memory block on repeating a half-move is gone after a reload; this is what is
        // left to warn on.
        const sameName = this.cloudConnections
            .some(existing => existing.connectionName === s3Connection.connectionName);
        this.confirmationService.confirm({
            message: (copy.lead ? `${copy.lead} ` : '')
                + `${s3Connection.connectionName} will move onto your Stream Vessel Cloud account, so it works everywhere you sign in.`
                + ' Its keys will be stored by Stream Vessel, and its buckets will be given the rules a'
                + ' browser needs to upload to them.'
                + (sameName ? ' Your account already has a connection of that name.' : '')
                + ' Move it?',
            header: copy.header,
            icon: 'pi pi-cloud-upload',
            ...(copy.acceptLabel ? { acceptLabel: copy.acceptLabel, rejectLabel: 'Not now' } : {}),
            accept: () => {
                this.promoting.add(s3Connection.connectionId);
                this.promoteService.promote(s3Connection).subscribe({
                    next: (created) => {
                        this.promoting.delete(s3Connection.connectionId);
                        this.messages.showSuccess(`${s3Connection.connectionName} is now in your account.`);
                        summarizeCorsOutcomes(created.corsOutcomes)
                            .filter(toast => toast.severity === 'error')
                            .forEach(toast => this.messageService.add(toast));
                        this.getConnections();
                        afterMove?.(created.connection);
                    },
                    error: (err) => {
                        this.promoting.delete(s3Connection.connectionId);
                        if (err instanceof AccountCopyLeftBehindError) {
                            // Moving again would make a second account copy; deleting this one is
                            // what the message asks for, so only the move is held.
                            this.halfMoved.add(s3Connection.connectionId);
                            console.warn('The device copy outlived the move', err.reason);
                            this.messages.showWarn(`${s3Connection.connectionName} is now in your account, but the`
                                + ' copy on this device is still here. Delete it when you are ready.',
                                CORS_ERROR_TOAST_LIFE_MS);
                            // The account copy is real, so what the move was for can still happen.
                            if (err.created) {
                                afterMove?.(err.created);
                            }
                        } else if (err instanceof UnreachableFromAccountError) {
                            this.messages.showWarn('Stream Vessel could not reach this storage from its own'
                                + ` servers, so ${s3Connection.connectionName} has to stay on this device.`,
                                CORS_ERROR_TOAST_LIFE_MS);
                        } else {
                            this.messages.showError(err, `${s3Connection.connectionName} could not be moved`);
                        }
                        this.getConnections();
                    }
                });
            }
        });
    }

    endpointOf(connection: Connection): string {
        return connectionTypeOf(connection).endpoint(connection);
    }

    accountOf(connection: Connection): string {
        return connectionTypeOf(connection).account(connection);
    }

    readonly canEdit = canEditConnection;
    /** Not a recipient's, and not one the storage provider manages. */
    readonly canDelete = canDeleteConnection;
    /** A connection the storage provider manages: shown locked, with no Edit or Delete. */
    readonly locked = isFederated;
    readonly lockLabel = federatedLockLabel;
    readonly lockReason = federatedLockReason;

    canShareAccess(connection: Connection): boolean {
        return this.sharingEnabled && isShareableConnection(connection);
    }

    /** The same button on a device connection, where it explains the way to sharing instead:
     *  onto the account, which a target with sign-in can offer. */
    offersDeviceShare(connection: Connection): boolean {
        return this.sharingEnabled && this.showAllTabs && isS3Connection(connection)
            && connection.owned !== false && !isShareableConnection(connection);
    }

    onShareDeviceConnection(connection: Connection): void {
        if (!isS3Connection(connection)) {
            return;
        }
        const name = connection.connectionName;
        const lead = 'Sharing works with connections on your Stream Vessel Cloud account.';
        const ask = (message: string, acceptLabel: string, accept: () => void) =>
            this.confirmationService.confirm({
                header: 'Share this connection', icon: 'pi pi-users',
                message: `${lead} ${message}`, acceptLabel, rejectLabel: 'Not now', accept,
            });
        switch (this.accountAccess) {
            case 'ready':
                this.confirmMove(connection, {
                    header: 'Move to your account to share',
                    lead: `${lead} ${name} is saved only on this device, so move it to your account first.`,
                    refusal: 'Only connections on your Stream Vessel Cloud account can be shared, and',
                    acceptLabel: 'Move and share',
                }, moved => this.onShare(moved));
                return;
            case 'signed-out':
                this.analyticsService.trackSignInPromptShown('device_share');
                ask(`${name} is saved only on this device, and its keys never leave this browser, so there`
                    + ' is nothing to give anyone access to yet. Sign in or create an account, then move'
                    + ` ${name} to your account to share it.`,
                    'Sign in or create an account', () => {
                        this.analyticsService.trackSignInPromptClicked('device_share');
                        this.auth.login(this.router.url, 'device_share');
                    });
                return;
            case 'terms':
                ask(`Accept the terms of service to finish setting up yours, then move ${name} to it to share it.`,
                    'Review the terms', () => this.repairAccount('terms', 'connections_list'));
                return;
            case 'waiting':
                this.messages.showWarn(`${lead} Your account is still loading. Try again in a moment.`);
                return;
            default:
                // Out of reach is often a missing host grant in the extension; ask for it rather
                // than leave a retry that fails the same way.
                this.messages.showWarn(`${lead} Your account could not be reached just now, so ${name}`
                    + ' cannot move there yet.');
                this.reachAccount();
        }
    }

    onDelete(s3Connection: Connection) {
        this.confirmationService.confirm({
            message: `Your ${s3Connection.connectionName} will be permanently deleted. Delete?`,
            header: 'Delete Confirmation',
            icon: 'pi pi-info-circle',
            accept: () => {
                this.s3ConnectionService.deleteConnection(s3Connection.connectionId,
                                                         { connector: s3Connection.connector }).subscribe({
                    next: () => {
                        // A save-time exposure check still running for this connection must not
                        // finish and re-create the record `remove` is about to drop — this
                        // component stays mounted through a row delete, so `takeUntilDestroyed`
                        // on that check does not see this (see checkExposureFor). Unrelated
                        // connections' entries are untouched: only this id's is ever looked up.
                        this.exposureChecks.get(s3Connection.connectionId)?.unsubscribe();
                        this.exposureChecks.delete(s3Connection.connectionId);
                        void this.maintenanceStore.remove(s3Connection.connectionId);
                        // Fire-and-forget, and passed the list as it stands: release()
                        // matches by id, so it does not matter that getConnections() has
                        // not refreshed yet. Never awaited — a grant Chrome declines to
                        // give back is untidy, not a failed deletion.
                        void this.hostAccess.release(s3Connection, this.s3Connections);
                        // The explorer outlives this page: without this, its panes would still
                        // list the deleted connection on the way back.
                        this.panes?.forgetConnection(s3Connection.connectionId);
                        this.getConnections();
                    },
                    error: (err) => {
                        console.error('Error deleting connection:', err);
                        // A list read before the backend learned it is federated still offers Delete.
                        if (federatedErrorCode(err) === 'FederatedConnectionLocked') {
                            this.messageService.add({
                                severity: 'warn', summary: 'This connection can\'t be deleted',
                                detail: federatedLockReason(), life: 10000,
                            });
                        }
                        this.getConnections();
                    }
                });
            },
            reject: (type: ConfirmEventType) => {
            }
        });
    }

    // A query param, not a path segment: the explorer sheds it without leaving its
    // route entry, so the shell is not rebuilt and its guard does not run twice.
    onOpen(s3Connection: S3Connection) {
        // This PC opens on its starting view, its folders and drives, as File Explorer opens it.
        if (isBuiltIn(s3Connection)) {
            void this.router.navigate(['this-pc']);
            return;
        }
        void this.router.navigate(['s3-explorer'], { queryParams: { open: s3Connection.connectionId } });
    }

    exportConnections() {
        if (!localOnlyClient()) {
            return;
        }

        // S3 only: importConnections rebuilds every entry as an S3Connection, so a record
        // from another connector would export into a file that cannot be read back.
        const localConnections = this.s3Connections.filter(
            conn => isS3Connection(conn) && conn.type === ConnectionTypeEnum.local
        );

        if (localConnections.length === 0) {
            this.confirmationService.confirm({
                message: 'No connections on this device to export.',
                header: 'Export Connections',
                icon: 'pi pi-info-circle',
                rejectVisible: false,
                acceptLabel: 'OK'
            });
            return;
        }

        // Create JSON blob
        const jsonStr = JSON.stringify(localConnections, null, 2);
        const blob = new Blob([jsonStr], { type: 'application/json' });

        // Create download link
        const url = window.URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `s3-connections-${new Date().toISOString().split('T')[0]}.json`;

        // Trigger download
        document.body.appendChild(link);
        link.click();

        // Cleanup
        document.body.removeChild(link);
        window.URL.revokeObjectURL(url);
    }

    importConnections(event: Event) {
        if (!localOnlyClient()) {
            return;
        }

        const input = event.target as HTMLInputElement;
        const file = input.files?.[0];

        if (!file) {
            return;
        }

        const reader = new FileReader();
        reader.onload = (e) => {
            try {
                const connections: unknown = JSON.parse(e.target?.result as string);

                if (!Array.isArray(connections)) {
                    throw new Error('Invalid JSON format: expected an array of connections');
                }
                if (connections.length === 0) {
                    this.showImportResult('The file holds no connections.', false);
                    return;
                }

                let imported = 0;
                const failures: { label: string; reason: string }[] = [];
                const settled = () => {
                    if (imported + failures.length === connections.length) {
                        this.showImportResult(importSummary(imported, failures), imported > 0);
                        this.getConnections();
                    }
                };

                connections.forEach((entry, index) => {
                    const read = readImportEntry(entry, index + 1);
                    if (read.kind === 'refused') {
                        failures.push(read);
                        settled();
                        return;
                    }
                    this.s3ConnectionService.createConnection(read.connection).subscribe({
                        next: () => {
                            imported++;
                            settled();
                        },
                        error: () => {
                            failures.push({ label: `"${read.connection.connectionName}"`, reason: 'it could not be saved' });
                            settled();
                        }
                    });
                });

            } catch (error) {
                this.confirmationService.confirm({
                    message: 'Failed to parse JSON file. Please ensure the file is a valid JSON array of connections.',
                    header: 'Import Error',
                    icon: 'pi pi-exclamation-triangle',
                    rejectVisible: false,
                    acceptLabel: 'OK'
                });
            }
        };

        reader.readAsText(file);

        // Reset input value to allow importing the same file again
        input.value = '';
    }

    private showImportResult(message: string, anyImported: boolean) {
        this.confirmationService.confirm({
            message,
            header: 'Import Complete',
            icon: anyImported ? 'pi pi-check-circle' : 'pi pi-exclamation-triangle',
            rejectVisible: false,
            acceptLabel: 'OK'
        });
    }

    recipientsOf(connectionId: string): string[] {
        return this.recipients.get(connectionId) ?? [];
    }

    onAcceptInvitation(connectionId: string): void {
        this.shareService.accept(connectionId).subscribe({
            next: () => this.refreshAfterInvitationChange(),
            error: (err) => {
                // A 404 means someone already acted on it elsewhere; the refresh shows the
                // truth either way, so there is nothing left to report as a failure.
                if (err?.status !== 404) {
                    console.error('Error accepting invitation:', err);
                }
                this.refreshAfterInvitationChange();
            },
        });
    }

    onDeclineInvitation(connectionId: string): void {
        this.shareService.decline(connectionId, 'invitation').subscribe({
            next: () => this.refreshAfterInvitationChange(),
            error: (err) => {
                // A 404 already achieved what decline asked for: there is no invitation left.
                if (err?.status !== 404) {
                    console.error('Error declining invitation:', err);
                }
                this.refreshAfterInvitationChange();
            },
        });
    }

    /** Cannot be undone from this side, and nothing anywhere tells the owner it happened —
     *  the confirmation must not read as though it does. */
    onLeaveConnection(s3Connection: S3Connection): void {
        this.confirmationService.confirm({
            header: 'Leave connection',
            message: `You will not see ${s3Connection.connectionName} again unless `
                + `${s3Connection.ownerEmail} shares it with you again.`,
            icon: 'pi pi-exclamation-triangle',
            accept: () => {
                this.shareService.decline(s3Connection.connectionId, 'accepted_connection').subscribe({
                    next: () => {
                        void this.stateService.clearConnectionState(s3Connection.connectionId);
                        this.panes?.forgetConnection(s3Connection.connectionId);
                        this.refreshAfterInvitationChange();
                    },
                    error: (err) => {
                        // A 404 already achieved what leaving asked for: there is no
                        // shared connection left, on this side or the server's. Any other
                        // failure left the share in place, and its explorer state with it.
                        if (err?.status === 404) {
                            void this.stateService.clearConnectionState(s3Connection.connectionId);
                            this.panes?.forgetConnection(s3Connection.connectionId);
                        } else {
                            console.error('Error leaving connection:', err);
                        }
                        this.refreshAfterInvitationChange();
                    },
                });
            },
            reject: (type: ConfirmEventType) => {
            }
        });
    }

    /** Whether the share endpoints can answer: always on the web, where the page sits behind
     *  sign-in; on a packaged client only once the account is ready, or every call is a 401. */
    private shareAccount$(): Observable<boolean> {
        return packagedApp() ? this.auth.accountReady$ : of(true);
    }

    /** Signed out: what the account said about shares no longer describes anyone's screen. */
    private forgetShares(): void {
        // Bumped so a request already in flight cannot put the old answer back.
        this.invitationGeneration++;
        this.countGeneration++;
        this.pendingInvitations = [];
        this.recipients = new Map();
    }

    private refreshAfterInvitationChange(): void {
        this.getConnections();
        this.loadPendingInvitations();
    }

    private loadPendingInvitations(): void {
        if (!this.showInvitations || !this.shareAccountReady) return;
        // Retried for ~30s on a 5xx, so a reload started later can land first and put back a
        // card the user has already answered.
        const generation = ++this.invitationGeneration;
        this.shareService.pending().subscribe({
            next: invitations => {
                if (generation !== this.invitationGeneration) return;
                this.pendingInvitations = invitations;
            },
            error: () => {
                // Keep the last good list: blanking it would look like every invitation
                // had been resolved.
            },
        });
    }

    private loadShareCounts(): void {
        if (!this.sharingEnabled || !this.shareAccountReady) return;
        // The list GET is retried for ~30s on a 5xx, so a reload started later can land first.
        const generation = ++this.countGeneration;
        this.shareService.list().subscribe({
            next: shares => {
                if (generation !== this.countGeneration) return;
                const byConnection = new Map<string, Map<string, string>>();
                for (const share of shares) {
                    const people = byConnection.get(share.connectionId) ?? new Map<string, string>();
                    // The server upserts on the lower-cased address, so two spellings of one
                    // person are one person here too.
                    const key = share.recipientEmail.trim().toLowerCase();
                    if (!people.has(key)) people.set(key, share.recipientEmail);
                    byConnection.set(share.connectionId, people);
                }
                this.recipients = new Map([...byConnection]
                    .map(([id, people]) => [id, [...people.values()]]));
            },
            error: () => {
                // Keep the last good counts: blanking them would make a shared connection
                // indistinguishable from one nobody can see.
            },
        });
    }
}
