import { Component, DestroyRef, EventEmitter, HostBinding, Input, OnInit, Output, ViewChild, inject, ChangeDetectionStrategy } from '@angular/core';
import { turnedOffOnServer, turnedOffOnServerNow } from '../../connectors/connection-types';
import { ConnectionTypeEnum } from '../../service/dto/connection';
import { maintenanceFor } from '../../../../service/maintenance-enabled';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { forkJoin, from, Subject } from 'rxjs';
import { filter, skip } from 'rxjs/operators';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { SelectChangeEvent } from "primeng/select";
import { Popover } from 'primeng/popover';
import { S3StateService } from "../../service/s3-state.service";
import { Connection, isAzureBlobConnection, isS3Connection, isShareableConnection, isWebDavConnection } from "../../service/dto/connection";
import { hostGrantReason, hostOf, hostOrigins } from "../../connectors/host-origins";
import { ConnectionScope } from "../../common/connection-scope";
import { ConnectionListing, DynamicS3ConnectionService } from "../../service/dynamic-s3-connection.service";
import { ExplorerPanesService } from "../../service/explorer-panes.service";
import { AnalyticsService } from '../../../../service/analytics.service';
import { OnboardingStateService } from '../../../../service/onboarding-state.service';
import { ActivationEvents } from '../../../../extension-points/activation-events';
import { HostAccessService } from '../../service/host-access.service';
import { parseBucketPath } from '@stream-vessel/s3-endpoint-kit';
import { PlacePermission } from '../../common/access-level';
import { FeaturesService } from '../../../../service/features.service';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { Connector } from '../../connectors/connector';
import { ConnectorId, DEFAULT_CONNECTOR } from '../../connectors/connector-id';
import { schemeFor } from '../../connectors/connector-scheme';
import { MessageService } from 'primeng/api';
import { corsVerdict } from '../../common/cors-remedy/cors-verdict';
import { corsRuleAddedToast } from '../../common/cors-remedy/cors-rule-added';
import { packagedApp } from '../../../../service/target';
import { connectionKindChip, marksConnectionKinds } from '../../common/connection-kind';
import { GitHubNotSignedIn } from '../../connectors/github/github-token.store';
import { githubEnabled } from '../../../../service/github-enabled';
import { GitHubConnectDialogService } from '../github-connect/github-connect-dialog.service';
import { MaintenanceResultStore, storedVerdict, touches } from '../../service/maintenance-result.store';
import { ExposureVerdict } from '../../service/dto/bucket-exposure';
import { permissionMessage } from '../../../../service/app-messages.service';
import { EXPOSURE_BADGE } from '../../common/exposure-wording';
import { CreateBucketDialogService } from '../create-bucket/create-bucket-dialog.service';
import { CreatedBucket } from '../../service/dto/CreatedBucket';
import { BucketListChanges } from '../../service/bucket-list-changes';
import { NewBucketOffers } from '../../service/new-bucket-offers';
import { regionOffer } from '../../common/new-bucket';
import { describeLoadError, editingFixes, isFederatedCause, LoadProblem } from '../../common/load-problem';
import { providerOfConnection } from '../../common/connection-provider';
import { canEditConnection, rootLabelOf, rootsAreFolders } from '../../connectors/connection-types';
import type { FolderPlace } from '../file-explorer/folder-tree/folder-tree.component';
import { ConnectionEditor } from '../s3-connections/connection-editor';

/** Numbers each selector's toast key: two panes show two selectors. */
let corsToasts = 0;

function pinFailure(error: unknown): string {
    return permissionMessage(error) ?? 'Try again.';
}

/** A pin added or removed in one selector, which every selector of the window follows (two panes). */
const pinsChanged = new Subject<{ connectionId: string; added?: BucketOption; removed?: string }>();

/** `exposure`: the last stored exposure reading. `pinned`: a folder pinned to This PC (offers Unpin). */
type BucketOption = { name: string; label?: string; exposure?: ExposureVerdict; pinned?: boolean };

@Component({
    selector: 'app-bucket-selector',
    templateUrl: './bucket-selector.component.html',
    styleUrls: ['./bucket-selector.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class BucketSelectorComponent implements OnInit {

    private readonly server = inject(ServerFeatures);
    /** The last connection listing, filtered again whenever the server's answer changes. */
    private listing?: ConnectionListing;
    /** Whether the open connection is an account one, whose maintenance the server can switch off. */
    private accountConnection = false;

    // Seeds only. The owning pane says where this selector starts; from then on the
    // dropdowns own `connection` and `bucket`.
    @Input() connectionId: string | null = null;
    @Input() bucket: any;

    /** Draws a chip that opens the controls in a dialog, instead of drawing them inline. */
    @Input() @HostBinding('class.compact') compact = false;

    @Output()
    bucketSelect: EventEmitter<ConnectionScope> = new EventEmitter<ConnectionScope>()

    set connections(list: Connection[]) {
        this.connectionList = list;
        this.marksKinds = marksConnectionKinds(list);
    }

    get connections(): Connection[] {
        return this.connectionList;
    }

    private connectionList: Connection[];
    private marksKinds = false;
    buckets: BucketOption[];
    readonly exposureBadge = EXPOSURE_BADGE;

    connection: any;
    needsAccessConnectionId: string | null = null;
    /** This selector's own toast, for its button: the app's toast takes no template. */
    readonly corsToastKey = `bucket-cors-${++corsToasts}`;
    /** Buckets whose rule is being written again, by name. */
    readonly corsRetrying = new Set<string>();
    /** A GitHub connection whose token GitHub has rejected: listing it again cannot help. */
    needsSignInConnectionId: string | null = null;
    scoped = false;
    scopedLabel = '';
    scopedPrefix = '';
    private readonly destroyRef = inject(DestroyRef);
    private readonly maintenanceStore = inject(MaintenanceResultStore);
    pickerVisible = false;
    accountUnreachable = false;
    listingFailed = false;
    listingInFlight = false;
    private listingGeneration = 0;
    private bucketsGeneration = 0;

    get listingNotice(): string | null {
        if (this.listingFailed) {
            return 'Your connections could not be loaded just now.';
        }
        if (this.accountUnreachable) {
            return 'Your account could not be reached just now. Connections on this device are not affected.';
        }
        return null;
    }

    private readonly connectionEditor = inject(ConnectionEditor);
    private readonly panes = inject(ExplorerPanesService, { optional: true });
    private access: Pick<ConnectionScope, 'permission' | 'canManageAccess' | 'accountConnection' | 'provider' | 'editableScope'
        | 'editableConnection' | 'ownerEmail' | 'ownsConnection' | 'history'> = { canManageAccess: false };

    /** The picked connection is an S3 one of the user's own, whose connector adds roots. Scoped
     *  is decided later, by the record, so `canCreateBucket` adds it. */
    private createsRoots = false;

    /** The last listing answered, as opposed to failing: only then does an empty list mean "none". */
    private rootsListed = false;

    /** Buckets other selectors created while this one's listing was out. */
    private namesAwaitingListing: { connectionId: string; name: string }[] = [];

    private connector?: ConnectorId;

    private static readonly ROOTS: Record<ConnectorId, { one: string; many: string }> = {
        s3: { one: 'bucket', many: 'buckets' },
        drive: { one: 'folder', many: 'folders' },
        github: { one: 'repository', many: 'repositories' },
        webdav: { one: 'folder', many: 'folders' },
        azure: { one: 'container', many: 'containers' },
        zoom: { one: 'user', many: 'users' },
        webex: { one: 'user', many: 'users' },
        disk: { one: 'place', many: 'places' },
        public: { one: 'link', many: 'links' },
    };

    // Once per install, and the storage read behind it is async — two selectors
    // initialising together would both find it unset and both report.
    private static firstBucketNotified = false;

    private get roots(): { one: string; many: string } {
        return BucketSelectorComponent.ROOTS[this.connector ?? DEFAULT_CONNECTOR];
    }

    get rootNoun(): string {
        const { one } = this.roots;
        return one.charAt(0).toUpperCase() + one.slice(1);
    }

    get rootNounPlural(): string {
        return this.roots.many;
    }

    get rootPlaceholder(): string {
        return `Select ${this.roots.one}`;
    }

    /** From the moment a root listing begins — at mount, a pick, a grant, a sign-in —
     *  until its roots are listed, refused, found scoped or failed. Also while the
     *  connections themselves are on their way, since no root can be listed before them.
     *  The dropdown shows a spinner and refuses to open meanwhile: what it held before
     *  was the previous connection's roots, and offering those is the bug. */
    get bucketsLoading(): boolean {
        return this.listingInFlight || this.rootsInFlight;
    }

    private rootsInFlight = false;

    get bucketPlaceholder(): string {
        if (this.bucketsLoading) {
            return `Loading ${this.roots.many}…`;
        }
        return this.noBucketsYet ? `No ${this.roots.many}` : this.rootPlaceholder;
    }

    get scopedSegments(): string[] {
        return this.scopedPrefix.split('/').filter(s => s.length > 0);
    }

    // The single fetch decorates a shared connection too. If it ever stops, every recipient
    // silently reads as unrestricted.
    private setAccess(connection?: Connection): void {
        this.connector = connection?.connector;
        this.accountConnection = connection?.type === ConnectionTypeEnum.cloud;
        // `owned !== false`: a device record carries no owner and is the user's own. A share
        // recipient may not spend the owner's keys on a bucket the share does not cover.
        this.createsRoots = !!connection && isS3Connection(connection) && connection.owned !== false
            && regionOffer(connection) !== null
            && this.registry.for({
                connectionId: connection.connectionId ?? '', rootId: '', connector: connection.connector,
            }).capabilities().addRoot;
        const editable = !!connection && isS3Connection(connection) && canEditConnection(connection);
        this.access = {
            permission: this.ceiling(connection),
            // Fails closed, unlike the connections list's `owned !== false`: that one defaults an
            // unknown to owned so local connections still list, this one gates a capability.
            // `=== true` on top of the shared rule, which admits an unknown owner.
            canManageAccess: this.server.shown('sharing') && !!connection
                && isShareableConnection(connection) && connection.owned === true,
            accountConnection: connection?.type === ConnectionTypeEnum.cloud,
            provider: connection && isS3Connection(connection) ? providerOfConnection(connection) : undefined,
            editableConnection: editable,
            editableScope: editable && !!parseBucketPath(connection.bucketPath).bucket,
            ownerEmail: connection && connection.owned === false ? connection.ownerEmail : undefined,
            // The backend says `owned` on every account connection, so an unknown one is not owned. A
            // device connection carries none and is always the user's own.
            ownsConnection: !!connection && (connection.type === ConnectionTypeEnum.cloud
                ? connection.owned === true : connection.owned !== false),
            history: connection && connection.owned === false ? connection.history : undefined,
        };
    }

    /**
     * The connection maximum: the floor under every gate that resolves no level of its own.
     * A share record answers it on the backend; a connector that cannot write answers it
     * here, because a device-stored connection has no share record and `canWrite(undefined)`
     * is true by deliberate design.
     *
     * Read-only-ness that lives only in row stamps leaves the rows nothing stamps — the
     * folder-tree root node (folder-tree.component.ts, which synthesises its root with no
     * permission) and the `..` row (file-list.component.html, which binds no
     * destinationPermission on purpose) — offering Upload, New folder and a drop target on
     * a connector that refuses all three.
     */
    private ceiling(connection?: Connection): PlacePermission | undefined {
        if (!connection) {
            return undefined;
        }
        return this.registry.for({
            connectionId: connection.connectionId ?? '', rootId: '', connector: connection.connector,
        }).capabilities().write ? connection.permission : 'NONE';
    }

    // Every scope downstream is built from this one, and the registry reads `connector`
    // off it — so without stamping it here every dispatch falls back to the default.
    private emitStorage(connectionId: string, bucket: string, rootPrefix?: string): void {
        this.bucketSelect.emit({
            connectionId, rootId: bucket, rootPrefix, connector: this.connector, ...this.access,
        });
    }

    constructor(private s3ConnectionService: DynamicS3ConnectionService,
                private registry: ConnectorRegistry,
                private stateService: S3StateService,
                private analyticsService: AnalyticsService,
                private onboardingState: OnboardingStateService,
                private activation: ActivationEvents,
                private hostAccess: HostAccessService,
                private features: FeaturesService,
                private githubDialog: GitHubConnectDialogService,
                private messageService: MessageService,
                private createBucketDialog: CreateBucketDialogService,
                private bucketListChanges: BucketListChanges,
                private newBucketOffers: NewBucketOffers) {
        this.destroyRef.onDestroy(() => this.newBucketOffers.withdraw(this));
        pinsChanged.pipe(filter(change => change.connectionId === this.connection), takeUntilDestroyed(this.destroyRef))
            .subscribe(({ connectionId, added, removed }) => added ? this.knowPin(added) : this.forgetPin(connectionId, removed!));
    }

    /** Only once the buckets are listed: a refused grant or a failed listing leaves a host the
     *  create could not reach either, and a list the dialog could not check names against. */
    get canCreateBucket(): boolean {
        return this.createsRoots && !this.scoped && !this.bucketsLoading && !!this.connection
            && this.rootsListed && !this.needsAccessConnectionId;
    }

    /** A connection with no buckets yet. The dropdown alone would read as broken. */
    get noBucketsYet(): boolean {
        return this.canCreateBucket && this.buckets?.length === 0;
    }

    /** Tells the explorer body below whether to offer a first bucket where the files would be. */
    private syncNewBucketOffer(): void {
        this.newBucketOffers.withdraw(this);
        if (this.noBucketsYet) {
            this.newBucketOffers.offer(this.connection, this, () => this.openCreateBucket());
        }
    }

    ngOnInit(): void {
        this.loadConnections();
        // The server's answer can arrive or change after the listing did.
        this.server.changes$.pipe(skip(1), takeUntilDestroyed(this.destroyRef))
            .subscribe(() => this.applyServerSwitches(this.openedConnections()));
        // A saved edit can move a scoped connection's bucket path, and the place shown must follow it.
        this.connectionEditor.saved$.pipe(
            filter(connectionId => connectionId === this.connection),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(connectionId => {
            this.scoped = false;
            this.scopedLabel = '';
            this.scopedPrefix = '';
            this.bucket = '';
            void this.gatedLoadBuckets(connectionId);
        });
        // Another pane's selector found this one's connection gone and emptied its pane: the
        // buckets still offered here belong to nothing, and picking one would list it again.
        this.panes?.connectionForgotten$.pipe(
            filter(connectionId => connectionId === this.connection),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(connectionId => this.dropConnection(connectionId));
        // An exposure check run while this selector is on screen (the Maintenance page in
        // another tab, a connection save) re-badges the list without a reload.
        this.maintenanceStore.keyChanges$.pipe(
            filter(key => !!this.connection && touches(key, 'exposure', this.connection)),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(() => this.badgeExposure());
        // Another selector created a bucket on the connection this one shows. The name is all
        // that changed, so it joins the options without a listing, and the pick stays. While
        // this one's own listing is out, the name waits for it: that listing may predate the create.
        this.bucketListChanges.changes$.pipe(
            filter(change => change.source !== this && change.connectionId === this.connection && !this.scoped),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(change => {
            if (this.rootsListed && !this.bucketsLoading) {
                this.addBucketOption(change.name);
            } else {
                this.namesAwaitingListing.push(change);
            }
        });
    }

    openCreateBucket(): void {
        const connectionId = this.connection;
        const record = this.connections?.find(c => c.connectionId === connectionId);
        const offer = record && isS3Connection(record) ? regionOffer(record) : null;
        if (!connectionId || !offer) {
            return;
        }
        this.createBucketDialog.open({
            connectionId,
            connector: record.connector,
            connectionName: record.connectionName,
            offer,
            existing: (this.buckets ?? []).map(option => option.name),
        }).onClose.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((created?: CreatedBucket) => {
            if (created) {
                this.onBucketCreated(connectionId, created);
            }
        });
    }

    private onBucketCreated(connectionId: string, created: CreatedBucket): void {
        this.bucketListChanges.notify(connectionId, created.name, this);
        if (connectionId !== this.connection) {
            return;
        }
        this.rootsListed = true;
        this.pickerVisible = false;
        this.openRoot(connectionId, created.name);
        // A user's very first bucket, made here, is still the first one listed.
        this.notifyFirstBucketListed(this.buckets);
        if (created.cors?.status === 'FAILED') {
            const scope: ConnectionScope = { connectionId, rootId: created.name, connector: 's3' };
            const retries = !!this.registry.for(scope).applyCorsRule;
            this.messageService.add({
                key: retries ? this.corsToastKey : undefined,
                severity: 'warn',
                summary: `Bucket ${created.name} created`,
                detail: 'Its CORS rules could not be set, so uploads from the browser into it will fail.'
                    + (retries ? '' : ' Open Connections and use Apply CORS on this connection to try again.'),
                life: retries ? 20000 : 10000,
                data: scope,
            });
            return;
        }
        this.messageService.add({ severity: 'success', summary: `Bucket ${created.name} created` });
    }

    /** The connection's connector where it pins folders as roots of their own (This PC). */
    private get pinner(): Connector | undefined {
        if (!this.connection || this.scoped) { return undefined; }
        const connector = this.registry.for({ connectionId: this.connection, rootId: '', connector: this.connector });
        return connector.pinFolder && connector.unpinRoot ? connector : undefined;
    }

    /** "Add a folder…" in the root dropdown, once the roots are listed. */
    get canPinFolder(): boolean {
        return !this.bucketsLoading && this.rootsListed && !!this.pinner;
    }

    /** Pins a folder the person picks in main's dialog, and opens it. */
    pinFolder(): void {
        const connectionId = this.connection;
        const pinner = this.pinner;
        if (!pinner) { return; }
        pinner.pinFolder(connectionId).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: id => {
                if (!id || connectionId !== this.connection) { return; }
                pinsChanged.next({ connectionId, added: { name: id, label: rootLabelOf(this.connector, id), pinned: true } });
                this.pickerVisible = false;
                this.bucket = id;
                this.stateService.saveBucket(connectionId, id);
                this.emitStorage(connectionId, id);
            },
            error: error => this.messageService.add({
                severity: 'error', summary: 'Could not add the folder', detail: pinFailure(error), life: 8000,
            }),
        });
    }

    /** A pane on the pin moves to the first root; the folder itself stays. */
    unpin(option: BucketOption, event: Event): void {
        event.stopPropagation();
        event.preventDefault();
        const connectionId = this.connection;
        const pinner = this.pinner;
        if (!pinner) { return; }
        pinner.unpinRoot(connectionId, option.name).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: () => pinsChanged.next({ connectionId, removed: option.name }),
            error: error => this.messageService.add({
                severity: 'error', summary: `Could not unpin ${option.label ?? option.name}`, detail: pinFailure(error), life: 8000,
            }),
        });
    }

    private knowPin(option: BucketOption): void {
        if (!this.rootsListed) { return; }
        this.buckets = [...(this.buckets ?? []).filter(known => known.name !== option.name), option];
    }

    private forgetPin(connectionId: string, id: string): void {
        this.buckets = (this.buckets ?? []).filter(known => known.name !== id);
        if (this.bucket === id) {
            this.bucket = this.buckets[0]?.name ?? '';
            this.stateService.saveBucket(connectionId, this.bucket);
            this.emitStorage(connectionId, this.bucket);
        }
    }

    /** The bucket-created toast's Try CORS again. */
    retryCors(scope: ConnectionScope): void {
        const apply$ = this.registry.for(scope).applyCorsRule?.(scope);
        if (!apply$ || this.corsRetrying.has(scope.rootId)) { return; }
        this.corsRetrying.add(scope.rootId);
        this.analyticsService.trackCorsFixApplied('bucket_created');
        // Never errors: a refusal is a FAILED outcome.
        apply$.pipe(
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(outcome => {
            this.corsRetrying.delete(scope.rootId);
            const written = corsVerdict(outcome) === 'written';
            this.analyticsService.trackCorsFixResult('bucket_created', written ? 'worked' : 'refused');
            this.messageService.clear(this.corsToastKey);
            this.messageService.add(written ? corsRuleAddedToast(scope.rootId) : {
                severity: 'error', summary: `Couldn't change the CORS rules of ${scope.rootId}`,
                detail: outcome?.error ?? 'The storage did not say why.', life: 10000,
            });
        });
    }

    private openRoot(connectionId: string, name: string): void {
        if (connectionId !== this.connection) {
            return;
        }
        this.addBucketOption(name);
        this.bucket = name;
        this.stateService.saveBucket(connectionId, name);
        this.emitStorage(connectionId, name);
    }

    /** Adds `name` in order, keeping every option already there with its exposure badge. */
    private addBucketOption(name: string): void {
        const options = new Map((this.buckets ?? []).map(option => [option.name, option]));
        if (options.has(name)) {
            return;
        }
        options.set(name, { name });
        this.buckets = [...options.keys()].sort().map(key => options.get(key));
        this.badgeExposure();
        this.syncNewBucketOffer();
    }

    /** The bucket the dropdown currently shows, with its badge. */
    get selectedBucketOption(): BucketOption | undefined {
        return this.buckets?.find(option => option.name === this.bucket);
    }

    /** Marks each listed bucket with its stored exposure reading. Reads the store only: a
     *  probe is the Maintenance page's to run, never a side effect of opening a dropdown. */
    private badgeExposure(): void {
        const connectionId = this.connection;
        if (!connectionId || !this.buckets?.length || (this.connector ?? DEFAULT_CONNECTOR) !== 's3'
            || !maintenanceFor(this.server, this.accountConnection)) {
            return;
        }
        void this.maintenanceStore.getExposure(connectionId).then(summary => {
            if (connectionId !== this.connection || !this.buckets) {
                return;
            }
            // Kept when nothing changed, so the dropdown does not re-process its options.
            if (this.buckets.some(option => option.exposure !== storedVerdict(summary, option.name))) {
                this.buckets = this.buckets.map(option => ({ name: option.name, exposure: storedVerdict(summary, option.name) }));
            }
        });
    }

    private openedConnections(): string[] {
        return this.panes ? this.panes.connectionIds() : [this.connectionId].filter(id => !!id);
    }

    /**
     * Offers only connections whose kind the server serves, and empties panes on the rest (see
     * forgetMissingConnections). Runs on every listing and on every change of the server's answer.
     */
    private applyServerSwitches(opened: string[]): void {
        const listing = this.listing;
        if (!listing) {
            return;
        }
        this.connections = listing.connections.filter(connection => !turnedOffOnServer(this.server, connection));
        const turnedOff = new Set(listing.connections
            .filter(connection => turnedOffOnServerNow(this.server, connection)).map(c => c.connectionId));
        this.forgetMissingConnections(opened, listing, turnedOff);
        if (!this.panes && this.connection && turnedOff.has(this.connection)) {
            this.dropConnection(this.connection);
        }
        // Who may share follows the server's answer too: the open place is sent again when it changes.
        const open = this.connections.find(c => c.connectionId === this.connection);
        if (open) {
            const before = this.access.canManageAccess;
            this.setAccess(open);
            if (this.access.canManageAccess !== before && this.bucket) {
                this.emitStorage(open.connectionId, this.bucket, this.scopedPrefix || undefined);
            }
        }
    }

    retryListing(): void {
        this.loadConnections();
    }

    private loadConnections(): void {
        const generation = ++this.listingGeneration;
        this.listingInFlight = true;
        // Taken now: a connection a pane opens while the listing is out is not in it.
        const opened = this.openedConnections();
        // State reads below (getCurrentConnection/getCurrentBucket) are sync
        // against S3StateService's snapshot — gate on hydration completing.
        // forkJoin so the connections fetch runs concurrently with hydration.
        forkJoin([
            from(this.stateService.whenReady()),
            this.s3ConnectionService.listConnections(true),
        ]).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
          next: ([, listing]) => {
            if (generation !== this.listingGeneration) {
                return;
            }
            this.listingInFlight = false;
            this.listingFailed = false;
            this.accountUnreachable = listing.accountFailed;
            this.listing = listing;
            this.applyServerSwitches(opened);

            // Only a pane that was never given one falls back to the last used.
            const initialConnectionId = this.connectionId || this.stateService.getCurrentConnection();
            if (!initialConnectionId) {
                return;
            }
            const found = this.connections.find(connection => connection.connectionId === initialConnectionId);
            if (!found) {
                return;
            }
            this.connection = found.connectionId;
            this.panes?.reviveConnection(this.connection);
            this.stateService.saveConnection(this.connection);
            void this.gatedLoadBuckets(this.connection);
          },
          error: () => {
            if (generation !== this.listingGeneration) {
                return;
            }
            this.listingInFlight = false;
            this.listingFailed = true;
          },
        });
    }

    /**
     * Panes open on connections the listing no longer holds: deleted or unshared on another
     * device, so nothing here cleaned up after them. Left alone, such a pane keeps listing its
     * connection under an empty picker. Every pane is checked, hidden ones included, since this
     * listing is the whole list. Each is forgotten as a delete on this device would forget it,
     * so the saved workspace stops naming it too. Only on a listing that read the account:
     * while it is unreachable or not signed in, its connections are absent without being gone.
     */
    private forgetMissingConnections(opened: string[], listing: ConnectionListing, turnedOff: ReadonlySet<string>): void {
        if (listing.accountFailed || listing.accountNotAsked) {
            return;
        }
        const listed = new Set(listing.connections.map(connection => connection.connectionId));
        // Each pane has a selector with the same listing; the first to get here clears them
        // all, and forgetConnection tells the rest so.
        const closed = opened.filter(id => (!listed.has(id) || turnedOff.has(id)) && this.panes?.forgetConnection(id) !== false);
        // Turned off on the server: its stored state stays, for when the server switches the kind on again.
        const gone = closed.filter(id => !turnedOff.has(id));
        gone.forEach(id => this.s3ConnectionService.forgetConnectionState(id));
        if (closed.length > gone.length && this.panes) {
            this.messageService.add({
                severity: 'info',
                summary: 'Turned off on this server',
                detail: 'The server no longer serves a connection the explorer had open. Select a connection to continue.',
            });
        }
        if (gone.length > 0 && this.panes) {
            this.messageService.add({
                severity: 'info',
                summary: gone.length === 1 ? 'Connection no longer available' : 'Connections no longer available',
                detail: gone.length === 1
                    ? 'A connection the explorer had open was not found. Select a connection to continue.'
                    : `${gone.length} connections the explorer had open were not found. Select a connection to continue.`,
            });
        }
    }

    private dropConnection(connectionId: string): void {
        ++this.bucketsGeneration;
        this.rootsInFlight = false;
        this.connections = (this.connections ?? []).filter(c => c.connectionId !== connectionId);
        this.connection = null;
        this.bucket = '';
        this.buckets = [];
        this.rootsListed = false;
        this.scoped = false;
        this.scopedLabel = '';
        this.scopedPrefix = '';
        this.needsAccessConnectionId = null;
        this.needsSignInConnectionId = null;
        this.setAccess(undefined);
        this.newBucketOffers.withdraw(this);
    }

    /**
     * Every root listing starts here, and the generation it hands back is what lets that
     * listing land: each async step — the grant, the record, the roots — compares it with
     * the current one and steps aside once a later listing has begun. An answer for the
     * connection picked before this one must neither populate the dropdown, nor pick a
     * root, nor emit a storage under it.
     */
    private beginRootListing(): number {
        this.buckets = [];
        this.rootsListed = false;
        this.rootsInFlight = true;
        this.newBucketOffers.withdraw(this);
        return ++this.bucketsGeneration;
    }

    private superseded(generation: number): boolean {
        return generation !== this.bucketsGeneration;
    }

    /** The listing is over — listed, refused, scoped or failed — unless a later one owns the flag. */
    private settleRootListing(generation: number): void {
        if (!this.superseded(generation)) {
            this.rootsInFlight = false;
        }
    }

    private resolveConnectionThenLoad(connectionId: string, generation: number): void {
        // Only an S3 connection or an account's Azure one, which the backend keeps as an S3 row,
        // can be scoped to a bucket path, and getConnection answers for those alone. Any other
        // connector is read from the listing already held.
        const known = this.connections?.find(c => c.connectionId === connectionId);
        if (known && !isS3Connection(known)
            && !(isAzureBlobConnection(known) && known.type === ConnectionTypeEnum.cloud)) {
            this.setAccess(known);
            this.loadBuckets(connectionId, known.connector, generation);
            return;
        }
        this.s3ConnectionService.getConnection(connectionId).subscribe({
            next: conn => {
                if (this.superseded(generation)) {
                    return;
                }
                // A device record deleted in another window reads back as nothing.
                if (!conn) {
                    this.reportUnreadable(generation);
                    return;
                }
                this.setAccess(conn);
                const { bucket, prefix } = parseBucketPath(conn.bucketPath);
                if (bucket) {
                    this.settleRootListing(generation);
                    this.scoped = true;
                    this.scopedLabel = prefix ? `${bucket}/${prefix}` : bucket;
                    this.scopedPrefix = prefix || '';
                    this.bucket = bucket;
                    // A scoped connection has no bucket step, so its pick is complete here.
                    this.pickerVisible = false;
                    this.emitStorage(connectionId, bucket, prefix || undefined);
                    return;
                }
                this.loadBuckets(connectionId, conn.connector, generation);
            },
            error: () => {
                if (!this.superseded(generation)) {
                    this.reportUnreadable(generation);
                }
            },
        });
    }

    /** The record, not the roots, is what could not be read; the toast says which. */
    private reportUnreadable(generation: number): void {
        this.settleRootListing(generation);
        this.messageService.add({ severity: 'error', summary: 'Could not read this connection.' });
    }

    async onConnectionSelect(event: SelectChangeEvent) {
        this.analyticsService.trackExplorerConnectionSelected();
        // Also cleared here: a pick that never reaches a listing — an ungranted host, a
        // scoped root — would leave the notice naming the connection before it.
        this.needsSignInConnectionId = null;
        this.stateService.saveConnection(event.value);
        this.panes?.reviveConnection(event.value);
        this.scoped = false;
        this.scopedLabel = '';
        this.scopedPrefix = '';
        this.bucket = '';
        this.setAccess(this.connections?.find(c => c.connectionId === this.connection));
        this.emitStorage(this.connection, this.bucket);

        await this.gatedLoadBuckets(event.value, true);
    }

    // prompt=true (user gesture): may open the priming dialog via ensureFor().
    // prompt=false (auto-load, no gesture): check-only via isGranted(), surface
    // the inline affordance instead of a modal. Gating runs BEFORE
    // resolveConnectionThenLoad so it also covers scoped connections (which
    // emit a storage descriptor straight into the explorer's object listing).
    private async gatedLoadBuckets(connectionId: string, prompt = false): Promise<void> {
        // Now, not when the listing answers: until then the dropdown would offer the
        // previous connection's roots.
        const generation = this.beginRootListing();
        const connection = this.connections?.find(c => c.connectionId === connectionId);
        // Every connection, not only the S3 ones: `granted` answers true for a connector
        // that asked for its own hosts at sign-in, and asks properly for the two that did
        // not. Narrowing this to isS3Connection is what left a WebDAV connection with
        // "Allow access ... and try again" and no button to do it with.
        if (connection) {
            let granted = false;
            try {
                granted = await this.granted(connection, prompt);
            } finally {
                // Refused, or a check that threw: either way no listing follows.
                if (!granted) {
                    this.settleRootListing(generation);
                }
            }
            if (this.superseded(generation)) {
                return;
            }
            if (!granted) {
                // The pick failed and its only remedy renders outside the modal.
                this.pickerVisible = false;
                this.needsAccessConnectionId = connectionId;
                return;
            }
        }
        this.needsAccessConnectionId = null;
        this.resolveConnectionThenLoad(connectionId, generation);
    }

    /** The affordance a refused grant leaves behind: the same pick, prompted again. */
    async grantAccess(connectionId: string): Promise<void> {
        await this.gatedLoadBuckets(connectionId, true);
    }

    /**
     * Whether this connection's hosts are granted, prompting only when a gesture is behind
     * the call. A connector this does not know asked for its own hosts when the user signed
     * in to it, so it needs nothing here.
     *
     * WebDAV is here rather than exempt because it is the one connector whose host is the
     * user's own server: the grant is taken in the connect dialog, but a record imported
     * from another device, or a permission revoked from chrome://extensions, leaves a
     * connection its client refuses to build. Without this branch that connection shows
     * "Allow access ... and try again" and has no button to do it with.
     */
    private async granted(connection: Connection, prompt: boolean): Promise<boolean> {
        if (isS3Connection(connection) || isAzureBlobConnection(connection)) {
            return prompt ? this.hostAccess.ensureFor(connection) : this.hostAccess.isGranted(connection);
        }
        if (isWebDavConnection(connection)) {
            const origins = hostOrigins(connection.baseUrl);
            return prompt
                ? this.hostAccess.ensureOrigins(hostOf(connection.baseUrl), origins,
                                                hostGrantReason(connection.baseUrl))
                : this.hostAccess.originsGranted(origins);
        }
        return true;
    }

    /** Restores type checking inside the dropdown's pTemplate blocks, where a
     *  template variable is `any`. */
    asConnection(value: unknown): Connection {
        return value as Connection;
    }

    /** Where this connection is held, as the connections list labels it. Blank while
     *  the list holds one kind only, which is every web build and every signed-out one. */
    kindChip(connection: Connection): string {
        return this.marksKinds ? connectionKindChip(connection) : '';
    }

    get connectionLabel(): string {
        return this.connections?.find(c => c.connectionId === this.connection)?.connectionName
            ?? 'Select connection';
    }

    /** The scoped label's tooltip, with the scheme its connector uses — see schemeFor. */
    get scopedTooltip(): string {
        return `${schemeFor(this.connector)}${this.scopedLabel}`;
    }

    /** Only the action: the breadcrumb beside the chip already shows the location. */
    get chipTooltip(): string {
        return this.scoped ? 'Switch connection' : `Switch connection or ${this.roots.one}`;
    }

    /** The chip shows the exposure badge only for a public bucket. */
    get chipBadge(): (typeof EXPOSURE_BADGE)['public'] | null {
        return !this.scoped && this.selectedBucketOption?.exposure === 'public' ? EXPOSURE_BADGE.public : null;
    }

    openPicker(): void {
        this.pickerVisible = true;
    }

    onBucketSelect(event: SelectChangeEvent) {
        this.pickerVisible = false;
        this.analyticsService.trackExplorerBucketSelected();
        this.stateService.saveBucket(this.connection, event.value);
        this.emitStorage(this.connection, this.bucket);
    }

    /**
     * Picking the root already open closes the dialog too: PrimeNG emits no change for it. Enter is
     * `picked` when it left the list closed; the same key opens it.
     */
    keepBucket(event: Event, picked = !!(event.target as HTMLElement).closest('[role="option"][aria-selected="true"]')): void {
        if (picked && this.bucket) {
            this.pickerVisible = false;
        }
    }

    @ViewChild('rootList') private rootList?: Popover;
    rootListValue: string | null = null;

    /**
     * The roots the folder tree lists beside the open one, as File Explorer lists Home and the
     * drives side by side: only where roots are folders (This PC). The same array until the
     * roots change, since the tree takes it as an input.
     */
    get folderPlaces(): readonly FolderPlace[] | null {
        if (this.scoped || !rootsAreFolders(this.connector) || !this.buckets?.length) {
            return null;
        }
        if (this.placesOf !== this.buckets) {
            this.placesOf = this.buckets;
            this.places = this.buckets.map(option => ({ rootId: option.name, label: option.label ?? option.name }));
        }
        return this.places;
    }
    private placesOf?: BucketOption[];
    private places: readonly FolderPlace[] = [];

    /** The breadcrumb caret's label, or null when there is nothing to switch to. */
    get switchRootLabel(): string | null {
        if (this.scoped || this.bucketsLoading || (this.buckets?.length ?? 0) < 2) {
            return null;
        }
        return `Switch ${this.roots.one}`;
    }

    /** Opens the root list under the breadcrumb caret. */
    openRootList(event: Event): void {
        // Reset each time: clicking the selected row clears the listbox's own value.
        this.rootListValue = this.bucket;
        this.rootList?.toggle(event, event.currentTarget);
    }

    /** Same as picking in the dialog. Re-picking the current root (or clearing it) only closes the list. */
    pickRoot(name: string | null): void {
        this.rootList?.hide();
        if (!name || name === this.bucket) {
            return;
        }
        this.bucket = name;
        this.onBucketSelect({ value: name } as SelectChangeEvent);
    }

    signInAgain(connectionId: string): void {
        const connection = this.connections?.find(c => c.connectionId === connectionId);
        if (!connection) {
            return;
        }
        this.githubDialog.open({ connectionId, connectionName: connection.connectionName })
            .onClose.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
                this.loadBuckets(connectionId, connection.connector, this.beginRootListing());
            });
    }

    // Root selection is the one moment no scope exists yet, so the scope handed to the
    // registry is rootless — the same placeholder shape a pane uses before a root is picked.
    private loadBuckets(connectionId: string, connector: ConnectorId | undefined, generation: number) {
        this.needsSignInConnectionId = null;
        this.registry.for({ connectionId, rootId: '', connector })
            .listRoots(connectionId).subscribe({
                next: buckets => {
                    if (this.superseded(generation)) {
                        return;
                    }
                    this.settleRootListing(generation);
                    this.rootsListed = true;
                    // A root's name on screen (This PC's `home` is Home); the value stays the id.
                    const pins = this.registry.for({ connectionId, rootId: '', connector });
                    this.buckets = buckets.map(name => {
                        const label = rootLabelOf(connector, name);
                        return { name, ...(label !== name ? { label } : {}), ...(pins.isPinnedRoot?.(name) ? { pinned: true } : {}) };
                    });
                    for (const waiting of this.namesAwaitingListing.splice(0)) {
                        if (waiting.connectionId === connectionId) {
                            this.addBucketOption(waiting.name);
                        }
                    }
                    this.notifyFirstBucketListed(this.buckets);
                    this.badgeExposure();
                    this.syncNewBucketOffer();
                    // Input first, so a cloned pane opens on the bucket it came from.
                    const preferred = this.bucket || this.stateService.getCurrentBucket(connectionId);
                    if (this.buckets.length > 0) {
                        this.bucket = this.buckets.find(bucket => bucket.name === preferred)?.name ?? this.buckets[0].name;
                        this.stateService.saveBucket(connectionId, this.bucket);
                        this.emitStorage(connectionId, this.bucket);
                    } else {
                        // Also when the pick was not the user's (a restore, a pane's input): the
                        // pane must drop a bucket that is gone and show the first-bucket prompt.
                        this.bucket = '';
                        this.emitStorage(connectionId, '');
                    }
                },
                // An empty dropdown otherwise reads as "none", not as "the listing failed".
                error: e => {
                    if (this.superseded(generation)) {
                        return;
                    }
                    this.settleRootListing(generation);
                    this.buckets = [];
                    if (e instanceof GitHubNotSignedIn && githubEnabled(this.features)) {
                        this.needsSignInConnectionId = connectionId;
                        return;
                    }
                    // The body below says so where the files would be.
                    const problem = describeLoadError(e, this.access);
                    const byName = problem.cause === 'denied' && (connector ?? DEFAULT_CONNECTOR) === 's3';
                    const failure: LoadProblem = byName ? {
                        ...problem,
                        title: `Could not load ${this.roots.many}`,
                        detail: "These keys can't list buckets. Open the bucket they can access by its name, or edit the connection and set its bucket path.",
                        inConnection: true,
                    } : isFederatedCause(problem.cause)
                        // Its title is the message ("Your access was removed"); the detail reads on from it.
                        ? problem
                        : { ...problem, title: `Could not load ${this.roots.many}` };
                    this.newBucketOffers.fail(connectionId, this, failure,
                        () => this.loadBuckets(connectionId, connector, this.beginRootListing()), {
                            openByName: byName ? name => this.openRoot(connectionId, name) : undefined,
                            // Offered, never opened by itself: a name that no longer works would hide the box for good.
                            suggestedName: byName ? this.bucket || this.stateService.getCurrentBucket(connectionId) || undefined : undefined,
                            edit: editingFixes(failure, this.access) ? () => this.connectionEditor.edit(connectionId) : undefined,
                        });
                },
            })
    }

    private notifyFirstBucketListed(buckets: { name: string }[]): void {
        // An installed-client onboarding metric: web traffic stays out of the funnel.
        if (!packagedApp()) return;
        if (!buckets || buckets.length === 0) {
            return;
        }
        // This PC's places are there from the start: listing them is no connection that worked.
        if (this.connector === 'disk') return;
        if (BucketSelectorComponent.firstBucketNotified) return;
        BucketSelectorComponent.firstBucketNotified = true;
        void this.onboardingState.isFirstBucketListed().then(already => {
            if (already) return;
            this.analyticsService.trackFirstBucketListed();
            void this.onboardingState.markFirstBucketListed()
                .then(() => this.activation.emit('first-bucket-listed'));
        });
    }
}

