import {
    Component, DestroyRef, ElementRef, OnDestroy, OnInit, ViewChild, inject, ChangeDetectionStrategy,
} from '@angular/core';
import { ServerFeatures } from '../../../service/server-config/server-features.service';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { GuardsCheckEnd, Router } from '@angular/router';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { Observable, Subscription, catchError, filter, forkJoin, map, of, switchMap, take } from 'rxjs';
import { parseBucketPath } from '@stream-vessel/s3-endpoint-kit';
import { ConnectionScope } from '../common/connection-scope';
import { ExplorerItem, parentOf } from '../common/explorer-item';
import { ConnectorId } from '../connectors/connector-id';
import { ConnectorRegistry } from '../connectors/connector-registry.service';
import { DynamicS3ConnectionService } from '../service/dynamic-s3-connection.service';
import { ConnectionShareService } from '../connectors/s3/backend/connection-share.service';
import { PublicLinkApiService, linkIsFor } from '../public-link/public-link-api.service';
import { isInvite, shareReaches } from '../common/share-scope';
import { ManageAccessData } from '../component/manage-access/manage-access.component';
import { Connection, ConnectionTypeEnum } from '../service/dto/connection';
import { ConnectionTypeResolver } from '../service/connection-type-resolver';
import { pathOf } from '../../../service/stale-toasts';
import { AnalyticsService } from '../../../service/analytics.service';
import { FeaturesService } from '../../../service/features.service';
import { McpTokenService } from '../../common/service/mcp/mcp-token.service';
import { McpToken } from '../../common/service/dto/McpToken';
import {
    ExistingAccess, ShareContext, ShareFix, ShareMethod, ShareMethodState, aiAppsAvailable, aiSolo, aiTitle, firstMethod,
    shareGate, shareMethods, shareTitle, usable,
} from './share-options';
import { AiPlace, aiAppsCount, aiPlaceKind, aiPlaceOf } from './ai-place';
import { addTrailingSlashIfStringIsNotEmpty } from '../common/key-path';
import { AiAccessPanelComponent } from './ai-access-panel.component';

/**
 * A connection from the Connections page, with no item to stand for it: the dialog asks Where,
 * the whole connection or one bucket.
 */
export interface ShareConnection {
    connectionId: string;
    connectionName: string;
    /** Absent means 's3'. */
    connector?: ConnectorId;
    /** Yours: Invite people and AI apps. Shared with you: AI apps alone. */
    owned: boolean;
    /** `bucket` or `bucket/prefix`: a connection limited to it offers no other place. */
    bucketPath?: string;
}

export interface ShareDialogData {
    storageDescriptor: ConnectionScope;
    items: readonly ExplorerItem[];
    /** The way the entry point asked for: "Use with AI apps…" names 'ai'. */
    method?: ShareMethod;
    /** From the Connections page: the connection, and Where in it. */
    connection?: ShareConnection;
}

/** The dialog's title: AI apps alone where that is all it shows. */
export function shareDialogTitle(data: ShareDialogData): string {
    const name = data.connection?.connectionName;
    if (data.method === 'ai' && aiSolo(data.storageDescriptor)) {
        return aiTitle(data.items, name ?? data.storageDescriptor.rootName ?? data.storageDescriptor.rootId);
    }
    return name !== undefined ? `Share “${name}”` : shareTitle(data.items);
}

/** The ways a whole connection or bucket can be shared: a link needs a file or a folder. */
const CONNECTION_METHODS: readonly ShareMethod[] = ['people', 'ai'];

/** The value of "Whole connection" in the Where picker. */
export const WHOLE_CONNECTION = '';

/** Each way's tab, its one-line description under the tabs, and what its count counts. */
const METHOD_TEXT: Record<ShareMethod, { name: string; icon: string; description: string; counted: [string, string] }> = {
    people: { name: 'People', icon: 'sv-icon sv-icon-users', counted: ['invited', 'invited'],
        description: 'Invite people by email. They sign in to Stream Vessel, and you can change or remove access anytime.' },
    public: { name: 'Public link', icon: 'sv-icon sv-icon-globe', counted: ['public link', 'public links'],
        description: 'A Stream Vessel page anyone with the link can open. No account needed. Revoke anytime.' },
    presigned: { name: 'Pre-signed', icon: 'sv-icon sv-icon-link', counted: ['pre-signed link', 'pre-signed links'],
        description: 'A download link to the file itself. Up to 7 days. Can’t be revoked.' },
    ai: { name: 'AI apps', icon: 'sv-icon sv-icon-sparkles', counted: ['AI app', 'AI apps'],
        description: 'Give an AI app such as Claude Code or ChatGPT access to this folder.' },
};

/**
 * Every way to share side by side, each usable here or saying why not (share-options.ts). A
 * fix (share the folder instead) re-targets this dialog rather than opening another.
 */
@Component({
    selector: 'app-share-dialog',
    templateUrl: './share-dialog.component.html',
    styleUrls: ['./share-dialog.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class ShareDialogComponent implements OnInit, OnDestroy {
    private readonly config = inject<DynamicDialogConfig<ShareDialogData>>(DynamicDialogConfig);
    private readonly ref = inject(DynamicDialogRef);
    private readonly router = inject(Router);
    private readonly connectors = inject(ConnectorRegistry);
    private readonly connections = inject(DynamicS3ConnectionService);
    private readonly types = inject(ConnectionTypeResolver);
    private readonly shares = inject(ConnectionShareService);
    private readonly publicLinkApi = inject(PublicLinkApiService);
    private readonly server = inject(ServerFeatures);
    private readonly analytics = inject(AnalyticsService);
    private readonly features = inject(FeaturesService);
    private readonly mcpTokens = inject(McpTokenService);
    private readonly host = inject(ElementRef<HTMLElement>);
    private readonly destroyRef = inject(DestroyRef);

    @ViewChild(AiAccessPanelComponent) aiPanel?: AiAccessPanelComponent;

    readonly text = METHOD_TEXT;

    storageDescriptor!: ConnectionScope;
    items: readonly ExplorerItem[] = [];
    connection?: Connection;
    states: ShareMethodState[] = [];
    method: ShareMethod = 'presigned';
    state?: ShareMethodState;
    existing?: ExistingAccess;
    loading = true;
    // Worked out once per load, not per change-detection pass.
    where = '';
    manageAccessData?: ManageAccessData;
    publicFolderName: string | null = null;
    /** Only the AI apps way, under its own title: a connection the user doesn't manage. */
    solo = false;
    aiPlace: AiPlace | null = null;
    private asked?: ShareMethod;
    private aiCount?: Subscription;
    /** The ways opened so far; their panels stay mounted, hidden, so a tab switch loses nothing. */
    readonly opened = new Set<ShareMethod>();
    private peopleTracked = false;

    /** From the Connections page: the connection, Where in it, and the buckets it offers. */
    target?: ShareConnection;
    /** The bucket chosen, or WHOLE_CONNECTION. */
    whereBucket = WHOLE_CONNECTION;
    /** The picker's value: back to `whereBucket` when a key is kept rather than lost. */
    whereSelected = WHOLE_CONNECTION;
    whereOptions: { label: string; value: string }[] = [{ label: 'Whole connection', value: WHOLE_CONNECTION }];
    /** Changes when the place does, so its panels start over on it. */
    placeKey = 0;

    ngOnInit(): void {
        this.storageDescriptor = this.config.data.storageDescriptor;
        this.items = this.config.data.items;
        this.asked = this.config.data.method;
        this.target = this.config.data.connection;
        if (this.target && !this.target.bucketPath) { this.loadBuckets(this.target.connectionId); }
        this.solo = this.asked === 'ai' && aiSolo(this.storageDescriptor);
        document.addEventListener('keydown', this.guardKeys, true);
        document.addEventListener('mousedown', this.guardPointer, true);
        document.addEventListener('click', this.guardPointer, true);
        // A link in a panel (the Shared access page, Connections), Back or the sidebar leaves the
        // page, and the dialog must not stay on top of where it went. Only a new page counts: the
        // explorer also navigates to rewrite its own query (?path=, ?open=). Closed once the
        // guards let the move through, not at its start: while a key is uncopied the page's
        // guard asks in this dialog (uncopiedKeyGuard), and staying keeps it open.
        this.router.events.pipe(
            filter((e): e is GuardsCheckEnd => e instanceof GuardsCheckEnd && e.shouldActivate
                && pathOf(e.urlAfterRedirects) !== pathOf(this.router.url)),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(() => this.ref.close());
        this.load();
    }

    ngOnDestroy(): void {
        document.removeEventListener('keydown', this.guardKeys, true);
        document.removeEventListener('mousedown', this.guardPointer, true);
        document.removeEventListener('click', this.guardPointer, true);
    }

    /** While the AI panel holds a key not yet copied, or is creating one. */
    private get guarding(): boolean {
        return !!this.aiPanel?.guarding;
    }

    /**
     * Escape and the dialog's own × and mask close it without asking anyone. While a key is
     * uncopied they are caught before PrimeNG sees them, and the panel asks instead. An Escape
     * meant for an open list inside the dialog is left alone.
     */
    private readonly guardKeys = (event: KeyboardEvent): void => {
        if (!this.guarding) { return; }
        const dialog = this.ownDialog();
        const target = event.target instanceof Element ? event.target : null;
        const onClose = event.key === 'Enter' && !!target?.closest('.p-dialog-close-button') && !!dialog?.contains(target);
        if (event.key !== 'Escape' && !onClose) { return; }
        if (event.key === 'Escape' && dialog?.querySelector('[role="combobox"][aria-expanded="true"]')) { return; }
        event.preventDefault();
        event.stopImmediatePropagation();
        this.askToClose();
    };

    private readonly guardPointer = (event: MouseEvent): void => {
        if (!this.guarding) { return; }
        const dialog = this.ownDialog();
        const target = event.target instanceof Element ? event.target : null;
        if (!dialog || !target) { return; }
        const onClose = !!target.closest('.p-dialog-close-button') && dialog.contains(target);
        const onMask = target.classList.contains('p-dialog-mask') && target.contains(dialog);
        if (!onClose && !onMask) { return; }
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.type === 'click' || onMask) { this.askToClose(); }
    };

    private ownDialog(): Element | null {
        return (this.host.nativeElement as HTMLElement).closest('.p-dialog');
    }

    private askToClose(): void {
        this.aiPanel?.leave(() => this.ref.close());
    }

    /** The created key's step: the tabs and Where give way to it until it is copied or left. */
    get showingResult(): boolean {
        return this.method === 'ai' && this.aiPanel?.step === 'created';
    }

    /** The chosen way's line under the tabs, naming the place the AI apps way gives. */
    get description(): string {
        if (this.method === 'ai' && this.aiPlace) {
            return `Give an AI app such as Claude Code or ChatGPT access to this ${aiPlaceKind(this.aiPlace)}.`;
        }
        return METHOD_TEXT[this.method].description;
    }

    /** What the tab's number counts, for a screen reader: "1 public link", "2 invited". */
    countLabel(method: ShareMethod): string {
        const count = this.countOf(method);
        return `${count} ${METHOD_TEXT[method].counted[count === 1 ? 0 : 1]}`;
    }

    /** The number on a way's tab: what is already shared that way here. */
    countOf(method: ShareMethod): number {
        const existing = this.existing;
        if (!existing) { return 0; }
        return method === 'people' ? existing.people : method === 'public' ? existing.publicLinks
            : method === 'ai' ? existing.aiApps ?? 0 : 0;
    }

    get single(): ExplorerItem | null {
        return this.items.length === 1 ? this.items[0] : null;
    }

    countChanged(kind: 'people' | 'publicLinks', count: number): void {
        if (this.existing) { this.existing[kind] = count; }
    }

    usable(method: ShareMethod): boolean {
        return usable(this.states, method);
    }

    choose(method: ShareMethod): void {
        if (method === this.method) {
            this.show(method);
        } else {
            this.afterKey(() => this.show(method));
        }
    }

    /** Runs `proceed` now, or once the user agrees to lose a key not yet copied; `stay` when they keep it. */
    private afterKey(proceed: () => void, stay?: () => void): void {
        if (this.guarding) {
            this.aiPanel!.leave(proceed, stay);
        } else {
            proceed();
        }
    }

    private show(method: ShareMethod): void {
        this.method = method;
        this.opened.add(method);
        this.state = this.states.find(s => s.method === method);
        if (method === 'people' && !this.peopleTracked && this.state?.available) {
            this.peopleTracked = true;
            this.analytics.trackManageAccessOpened(this.target ? 'connections_list' : 'explorer_menu');
        }
    }

    /** Where, from the Connections page: asks first while a key for the place before is uncopied. */
    chooseWhere(bucket: string): void {
        if (bucket === this.whereBucket) { return; }
        this.afterKey(() => this.moveTo(bucket), () => this.whereSelected = this.whereBucket);
    }

    private moveTo(bucket: string): void {
        this.whereBucket = bucket;
        this.whereSelected = bucket;
        this.describe();
        this.placeKey++;
    }

    /** A connection's buckets, where its credentials can list them; otherwise the whole connection alone. */
    private loadBuckets(connectionId: string): void {
        this.connections.getBuckets(connectionId).pipe(catchError(() => of([] as string[])), takeUntilDestroyed(this.destroyRef))
            .subscribe(buckets => this.whereOptions = [
                { label: 'Whole connection', value: WHOLE_CONNECTION },
                ...buckets.map(bucket => ({ label: bucket, value: bucket })),
            ]);
    }

    applyFix(fix: ShareFix): void {
        this.afterKey(() => this.fix(fix));
    }

    private fix(fix: ShareFix): void {
        if (fix.kind === 'connections') {
            void this.router.navigate(['/s3-connections']);
            return;
        }
        const target = this.method;
        this.opened.clear();
        this.items = [fix.folder];
        this.config.header = shareDialogTitle({ storageDescriptor: this.storageDescriptor, items: this.items, method: this.asked });
        this.load(target);
    }

    private context(): ShareContext {
        const scope = this.storageDescriptor;
        return {
            ...shareGate({ share: this.connectors.for(scope).capabilities().share }, this.server),
            ai: aiAppsAvailable(this.features, this.server),
            storageDescriptor: scope,
            items: this.items,
            connection: this.connection,
        };
    }

    /** Counts are read only for one item its owner can manage: nobody else may list them. */
    private load(keep?: ShareMethod): void {
        this.loading = true;
        const scope = this.storageDescriptor;
        const item = this.single;
        const owner = !!scope.canManageAccess && !!item;
        const gate = this.context();
        // An owner's connection and a device one are read directly; only one shared with you
        // needs the listing, the one place that says who owns it.
        const connection$: Observable<Connection | undefined> = this.connection ? of(this.connection)
            : (scope.canManageAccess
                ? this.connections.getConnection(scope.connectionId)
                : this.types.typeOf(scope.connectionId).pipe(switchMap(type => type === ConnectionTypeEnum.local
                    ? this.connections.getDeviceConnection(scope.connectionId)
                    : this.connections.getConnections(true).pipe(map(list => list.find(c => c.connectionId === scope.connectionId))))))
                .pipe(catchError(() => of(undefined)));
        // People the owner invited, for a file as for a folder: an invite to its folder reaches it.
        const people$ = owner && gate.people === 'shown'
            ? this.shares.list(scope.connectionId).pipe(
                map(list => list.filter(s => isInvite(s) && shareReaches(s, scope.rootId, item!.id)).length),
                catchError(() => of(0)))
            : of(0);
        const links$ = owner && gate.public === 'shown'
            ? this.publicLinkApi.list(scope.connectionId).pipe(
                map(list => list.filter(l => linkIsFor(l, scope.rootId, item!)).length), catchError(() => of(0)))
            : of(0);
        // Your own keys and apps, read afresh on every open wherever AI apps are offered, a
        // connection shared with you included: an app may have connected in another tab, or
        // another account signed in. Only the owner's summary counts them.
        if (shareMethods(gate).some(st => st.method === 'ai')) { this.mcpTokens.refresh(); }
        const aiShown = owner && shareMethods(gate).some(st => st.method === 'ai');
        const tokens$: Observable<McpToken[]> = aiShown ? this.mcpTokens.tokens$.pipe(take(1)) : of([]);
        forkJoin([connection$, people$, links$, tokens$]).pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(([connection, people, publicLinks, tokens]) => {
                this.connection = connection;
                const all = shareMethods(this.context());
                this.states = this.solo ? all.filter(st => st.method === 'ai')
                    : this.target ? all.filter(st => CONNECTION_METHODS.includes(st.method)) : all;
                this.describe();
                const ai = aiShown && this.aiPlace ? aiAppsCount(tokens, this.aiPlace) : null;
                this.existing = owner ? { people, publicLinks, ...(ai ? { aiApps: ai.count, aiExact: ai.exact } : {}) } : undefined;
                this.aiCount?.unsubscribe();
                // The panel creates and revokes keys: the summary follows.
                this.aiCount = ai ? this.mcpTokens.tokens$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(list => {
                    if (!this.existing || !this.aiPlace) { return; }
                    const now = aiAppsCount(list, this.aiPlace);
                    this.existing.aiApps = now.count;
                    this.existing.aiExact = now.exact;
                }) : undefined;
                this.loading = false;
                // A fix keeps the way that was showing, as for every other way.
                this.show(usable(this.states, keep) ? keep! : firstMethod(this.states, this.items, this.existing, this.asked));
            });
    }

    private describe(): void {
        if (this.target) {
            this.describeConnection(this.target);
            return;
        }
        const scope = this.storageDescriptor;
        const item = this.single;
        const place = item?.isFolder ? item.displayPath : parentOf((item ?? this.items[0])?.displayPath ?? '');
        this.where = [this.connection?.connectionName, scope.rootName ?? scope.rootId, place.replace(/\/$/, '')]
            .filter(Boolean).join(' › ');
        this.manageAccessData = {
            connectionId: scope.connectionId,
            prefillPath: `${scope.rootId}/${item?.id ?? ''}`,
            connectionName: this.connection?.connectionName,
        };
        const fix = this.states.find(s => s.method === 'public')?.fix;
        this.publicFolderName = fix?.kind === 'folder' ? fix.folder.name : null;
        this.aiPlace = item?.isFolder ? aiPlaceOf(scope, item) : null;
    }

    /**
     * A connection from the Connections page: the whole of it or the bucket chosen, or the place it
     * is limited to. Inviting people keeps the Connections page's own scope controls, started on
     * the bucket chosen.
     */
    private describeConnection(target: ShareConnection): void {
        const name = target.connectionName;
        let bucket = this.whereBucket;
        let keyPrefix = '';
        if (target.bucketPath) {
            const limited = parseBucketPath(target.bucketPath);
            bucket = limited.bucket;
            keyPrefix = addTrailingSlashIfStringIsNotEmpty(limited.prefix);
        }
        this.where = [name, bucket, keyPrefix.replace(/\/$/, '')].filter(Boolean).join(' › ');
        this.aiPlace = {
            connectionId: target.connectionId,
            ...(bucket ? { bucket } : {}),
            ...(bucket && keyPrefix ? { keyPrefix } : {}),
            ...(target.connector ? { connector: target.connector } : {}),
            name: keyPrefix ? keyPrefix.replace(/\/$/, '').split('/').pop()! : bucket || name,
        };
        this.manageAccessData = {
            connectionId: target.connectionId,
            connectionName: name,
            // A limited connection starts on its own place, which the panel reads from the connection.
            ...(!target.bucketPath && bucket ? { prefillPath: `${bucket}/` } : {}),
        };
        this.publicFolderName = null;
    }
}
