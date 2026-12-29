import { Component, DestroyRef, Input, OnChanges, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TitleCasePipe } from '@angular/common';
import { catchError, map, Observable, of, shareReplay } from 'rxjs';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { SelectButtonModule } from 'primeng/selectbutton';
import { AutoCompleteModule } from 'primeng/autocomplete';
import { FilePermission, McpTokenScope } from '../../service/dto/McpToken';
import { anyPermissionWorksAt, shareLevelNeeded } from '../../service/mcp/mcp-file-permissions';
import {
    draftError, duplicateIndexes, MAX_TOKEN_BUCKET_LENGTH, MAX_TOKEN_SCOPES, McpScopeDraft, McpScopeDraftError,
    normalizeKeyPrefix, sharedFloor, toTokenScope, typedFolder
} from '../../service/mcp/mcp-token-scope';
import { AccessLevel, MAX_KEY_PREFIX_LENGTH, SharedScope } from '../../../storage-manager/service/dto/connection-share';
import { levelCovers, levelLabel } from '../../../storage-manager/common/access-level';
import { S3BackendConnectionService } from '../../../storage-manager/connectors/s3/backend/s3-backend-connection.service';
import { ConnectorId } from '../../../storage-manager/connectors/connector-id';
import { rootNoun } from '../../../storage-manager/connectors/connector-scheme';
import { ConnectorRegistry } from '../../../storage-manager/connectors/connector-registry.service';
import { isObjectStorage, isS3Connection } from '../../../storage-manager/service/dto/connection';
import { parseBucketPath } from '@stream-vessel/s3-endpoint-kit';

type Reach = 'all' | 'some';

type PlaceGroup = FormGroup<{
    connectionId: FormControl<string | null>;
    bucket: FormControl<string | null>;
    keyPrefix: FormControl<string | null>;
}>;

interface BucketList {
    loading: boolean;
    /** Left empty when ListBuckets is refused or fails. */
    buckets: string[];
    /** The listing failed rather than coming back empty: worth one more try on request. */
    failed: boolean;
}

/** `usable` is false when none of the key's permissions works at that level. */
type SharedCeiling = { level: AccessLevel | 'NONE'; partial: boolean; usable: boolean } | null;

interface ConnectionOption {
    label: string;
    value: string;
    /** Absent means 's3'. */
    connector?: ConnectorId;
    /** Set on a connection shared with the caller: the grants it holds there, place by place. */
    grants?: SharedScope[];
    /** Set in `single` mode on a connection scoped to a bucket path: the server refuses a place outside it. */
    scope?: { bucket: string; prefix: string };
}

type PlaceError = McpScopeDraftError | 'bucketRequired' | 'outsideScope';

const PLACE_ERROR_TEXT: Record<PlaceError, string> = {
    connectionRequired: 'Choose a connection.',
    bucketRequired: 'Choose a bucket.',
    outsideScope: 'This connection is limited to one bucket path. Choose a folder inside it.',
    prefixNeedsBucket: 'A folder needs a bucket.',
    prefixOnlySlashes: 'A folder of only slashes would mean the whole bucket. Leave it empty for that.',
    bucketHasSlash: 'A bucket name cannot contain a slash. Put the folder in the folder field.',
    bucketTooLong: `Bucket names are at most ${MAX_TOKEN_BUCKET_LENGTH} characters.`,
    prefixTooLong: `Keep the folder under ${MAX_KEY_PREFIX_LENGTH} characters.`,
};

/**
 * "Where it works": every connection on the account, or only the places listed, each a connection
 * optionally narrowed to a bucket and a folder. The token dialog and the MCP consent screen both
 * use it, and the server checks what either sends with the same rules (TokenScopeRows).
 *
 * With `single` it is one place: one row, bucket required, optionally opened on `initialPlace`.
 * Used for a log agent's folder and an automation's watched folder.
 */
@Component({
    selector: 'app-mcp-places',
    imports: [ReactiveFormsModule, ButtonModule, InputTextModule, SelectModule, SelectButtonModule,
        AutoCompleteModule, TitleCasePipe],
    changeDetection: ChangeDetectionStrategy.Eager,
    templateUrl: './mcp-places.component.html'
})
export class McpPlacesComponent implements OnChanges, OnInit {

    /** What is being limited, in the sentences that name it. */
    @Input() credential: 'token' | 'app' | 'agent' | 'automation' = 'token';

    /** List only connections the user owns (log agents require that). */
    @Input() ownedOnly = false;

    /** List only S3 connections: automations and log agents work on no other storage. */
    @Input() s3Only = false;

    /** The place to open on. Read at init: in `single` mode its one row; otherwise "Only these"
     *  with this place as the first row (the sign-in screen's suggested place). */
    @Input() initialPlace: McpTokenScope | null = null;

    /** `initialPlace` names a connection that is no longer available. */
    initialPlaceUnavailable = false;

    /** One place on an owned connection, its bucket required. Read once, at init. */
    @Input() single = false;

    /** The credential's file permissions, which a shared connection may allow less than. */
    @Input() filePermissions: FilePermission[] = ['LIST', 'OPEN'];

    readonly reachOptions = [
        { label: 'All connections', value: 'all' },
        { label: 'Only these', value: 'some' }
    ];

    readonly maxPlaces = MAX_TOKEN_SCOPES;

    /** Account connections only: a token never reaches a connection stored on this device. */
    connectionOptions: ConnectionOption[] = [];
    connectionsState: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';
    /** One per row, filled once a submit has been attempted, so a row is not red before anyone
     *  has touched it. Recomputed per form change rather than per render: the duplicate check
     *  compares every row with every other. */
    placeErrors: (string | null)[] = [];
    /** One per row, for the same reason: recomputed when the rows, the permissions or the connections change. */
    sharedCeilings: SharedCeiling[] = [];
    /** A level as every screen names it. */
    readonly levelName = levelLabel;
    private placesSubmitted = false;
    folderSuggestions: string[] = [];
    private readonly bucketLists = new Map<string, BucketList>();
    private readonly folderLists = new Map<string, Observable<string[]>>();
    private folderGeneration = 0;

    private readonly destroyRef = inject(DestroyRef);

    form = this.formBuilder.nonNullable.group({
        reach: ['all' as Reach],
        places: this.formBuilder.array<PlaceGroup>([])
    });

    constructor(private formBuilder: FormBuilder,
                private connectionService: S3BackendConnectionService,
                private connectors: ConnectorRegistry) {
        this.form.controls.reach.valueChanges
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(reach => this.onReachChange(reach));
        this.places.valueChanges
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(() => {
                if (this.placesSubmitted) this.placeErrors = this.computePlaceErrors();
                this.sharedCeilings = this.computeSharedCeilings();
            });
    }

    ngOnInit(): void {
        if (this.single || this.initialPlace) this.reach.setValue('some');
    }

    /** Back to every connection, with no rows: a suggested place the user cleared. */
    reset(): void {
        this.initialPlace = null;
        this.initialPlaceUnavailable = false;
        this.places.clear();
        this.placeErrors = [];
        if (!this.single) this.reach.setValue('all');
    }

    ngOnChanges(): void {
        this.sharedCeilings = this.computeSharedCeilings();
    }

    get reach(): FormControl<Reach> { return this.form.controls.reach; }



    /** Enter in a bucket or folder field must not submit the form around this one: on the consent
     *  screen that is the grant itself, approved with a half-typed folder. Buttons keep it. */
    keepEnterInField(event: Event): void {
        if (event.target instanceof HTMLInputElement) event.preventDefault();
    }

    get places(): FormArray<PlaceGroup> { return this.form.controls.places; }

    get isScoped(): boolean { return this.reach.value === 'some'; }

    addPlace(): void {
        if (this.places.length >= (this.single ? 1 : this.maxPlaces)) return;
        // Only the first row: prefilling every row with the one connection makes each new row a
        // duplicate of the first before the user has touched it.
        const onlyConnection = this.connectionOptions.length === 1 && this.places.length === 0;
        this.places.push(this.formBuilder.group({
            connectionId: new FormControl<string | null>(onlyConnection ? this.connectionOptions[0].value : null),
            bucket: new FormControl<string | null>(null),
            keyPrefix: new FormControl<string | null>(null)
        }));
        this.loadBuckets(this.places.at(this.places.length - 1).value.connectionId);
        this.startInsideScope(this.places.length - 1);
        this.applyInitialPlace();
    }

    /** Applies `initialPlace` to the first row. If its connection is gone, clears the row instead of
     *  leaving another connection prefilled, which an edit would save by mistake. */
    private applyInitialPlace(): void {
        const initial = this.initialPlace;
        if (!initial || this.places.length !== 1) return;
        this.initialPlace = null;
        if (!this.connectionOptions.some(option => option.value === initial.connectionId)) {
            this.initialPlaceUnavailable = true;
            this.places.at(0).patchValue({ connectionId: null, bucket: null, keyPrefix: null });
            return;
        }
        this.places.at(0).patchValue({
            connectionId: initial.connectionId, bucket: initial.bucket ?? null, keyPrefix: initial.keyPrefix || null
        });
        this.loadBuckets(initial.connectionId);
    }

    /** Current value of the single row. */
    get draftPlace(): McpScopeDraft | null {
        return this.places.length ? this.places.at(0).getRawValue() : null;
    }

    removePlace(index: number): void {
        if (this.places.length <= 1) return;
        this.places.removeAt(index);
    }

    /** Buckets and folders belong to the connection they were picked on. */
    onPlaceConnectionChange(index: number): void {
        const place = this.places.at(index);
        place.patchValue({ bucket: null, keyPrefix: null });
        this.dropFolderSuggestions();
        this.loadBuckets(place.value.connectionId);
        this.startInsideScope(index);
    }

    /** A single place on a scoped connection opens at the scope's root rather than at an empty
     *  folder, which would name the bucket root the connection cannot reach. */
    private startInsideScope(index: number): void {
        const place = this.places.at(index);
        const scope = this.scopeOf(place.value.connectionId);
        if (scope) place.patchValue({ bucket: scope.bucket, keyPrefix: scope.prefix || null });
    }

    private scopeOf(connectionId: string | null | undefined): { bucket: string; prefix: string } | undefined {
        return this.connectionOptions.find(option => option.value === connectionId)?.scope;
    }

    private connectorOf(connectionId: string | null | undefined): { connector?: ConnectorId } {
        const connector = this.connectionOptions.find(option => option.value === connectionId)?.connector;
        return connector ? { connector } : {};
    }

    /** What the row's connection calls its top level: a bucket, or a container on Azure. */
    rootName(index: number): 'bucket' | 'container' {
        return rootNoun(this.connectorOf(this.places.at(index)?.value.connectionId).connector);
    }

    /** A folder belongs to the bucket it was picked in. */
    onPlaceBucketChange(index: number): void {
        this.places.at(index).patchValue({ keyPrefix: null });
        this.dropFolderSuggestions();
    }

    /** Shown as stored, with its trailing slash, so `projects/alpha` cannot read as also
     *  covering `projects/alpha-secret/`. */
    onPrefixBlur(index: number): void {
        const place = this.places.at(index);
        const normalized = normalizeKeyPrefix(place.value.keyPrefix);
        // A folder of only slashes stays as typed, so the submit this blur precedes can refuse it
        // rather than find an empty field and widen the row to the whole bucket.
        if (normalized || !(place.value.keyPrefix ?? '').trim()) {
            place.patchValue({ keyPrefix: normalized || null });
        }
    }

    /** Subfolders of the folder typed so far, one listing per level, so the name need not be
     *  typed blind. A folder that does not exist yet can still be typed: an agent may create it. */
    suggestFolders(index: number, query: string): void {
        const { connectionId, bucket } = this.places.at(index).getRawValue();
        const typed = typedFolder(query);
        const parent = typed.slice(0, typed.lastIndexOf('/') + 1);
        this.dropFolderSuggestions();
        const generation = this.folderGeneration;
        if (!connectionId || !bucket?.trim()) return;
        this.foldersUnder(connectionId, bucket.trim(), parent)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(folders => {
                if (generation !== this.folderGeneration) return;
                this.folderSuggestions = folders.filter(folder => folder.startsWith(typed));
            });
    }


    bucketList(index: number): BucketList | undefined {
        const connectionId = this.places.at(index)?.value.connectionId;
        return connectionId ? this.bucketLists.get(connectionId) : undefined;
    }

    /** Listed buckets plus the row's own if missing, so a saved bucket still shows when it isn't listed. */
    bucketOptions(index: number, list: BucketList | undefined): string[] {
        const buckets = list?.buckets ?? [];
        const current = (this.places.at(index)?.value.bucket ?? '').trim();
        return current && !buckets.includes(current) ? [current, ...buckets] : buckets;
    }

    /** A listing that failed or came back empty takes a typed name instead. A key limited to
     *  named buckets often lists none of them, and a picker with no options would leave only the
     *  whole connection. */
    typesBucket(list: BucketList | undefined): boolean {
        return !!list && !list.loading && list.buckets.length === 0;
    }

    /** Every row's autocomplete reads this one array, so what another row or bucket was shown must
     *  not stay on offer — nor come back when a listing already in flight for it lands. */
    private dropFolderSuggestions(): void {
        this.folderSuggestions = [];
        this.folderGeneration++;
    }

    retryBuckets(index: number): void {
        this.loadBuckets(this.places.at(index).value.connectionId);
    }

    loadConnections(): void {
        this.connectionsState = 'loading';
        this.connectionService.getConnections(true)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: connections => {
                    // The MCP tools work on S3 and Azure: the server refuses a place on any other connector.
                    this.connectionOptions = connections.filter(c => (this.s3Only ? isS3Connection(c) : isObjectStorage(c))
                        && (!this.ownedOnly || c.owned !== false)).map(c => {
                        const { bucket, prefix } = parseBucketPath(c.bucketPath);
                        const shared = c.owned === false;
                        // A backend without per-grant scopes reports only the connection's best level.
                        const grants = c.scopes ?? [{ shareId: '', bucket: '', keyPrefix: '', permission: c.permission }];
                        return {
                            value: c.connectionId!,
                            label: shared && c.ownerEmail ? `${c.connectionName} (shared by ${c.ownerEmail})` : c.connectionName,
                            ...(c.connector ? { connector: c.connector } : {}),
                            ...(shared ? { grants } : {}),
                            ...(this.single && bucket ? { scope: { bucket, prefix: normalizeKeyPrefix(prefix) } } : {})
                        };
                    });
                    this.connectionsState = 'ready';
                    this.sharedCeilings = this.computeSharedCeilings();
                    this.ensureFirstPlace();
                },
                error: () => this.connectionsState = 'failed'
            });
    }

    private onReachChange(reach: Reach): void {
        if (reach !== 'some') return;
        // Ready with none is asked again too: one may have been added in another tab since.
        const stale = this.connectionsState === 'idle' || this.connectionsState === 'failed'
            || (this.connectionsState === 'ready' && this.connectionOptions.length === 0);
        if (stale) this.loadConnections();
        this.ensureFirstPlace();
    }

    /** "Only these" opens on one row, once there is a connection to put in it. */
    private ensureFirstPlace(): void {
        if (this.isScoped && this.places.length === 0 && this.connectionOptions.length) this.addPlace();
    }

    /** Once per connection, unless the last try failed: a moment's 5xx must not leave every row
     *  on that connection typing its bucket blind for the rest of the dialog. */
    private loadBuckets(connectionId: string | null): void {
        if (!connectionId || (this.bucketLists.has(connectionId) && !this.bucketLists.get(connectionId)!.failed)) return;
        const list: BucketList = { loading: true, buckets: [], failed: false };
        this.bucketLists.set(connectionId, list);
        const scope = { connectionId, rootId: '', ...this.connectorOf(connectionId) };
        this.connectors.for(scope).listRoots(connectionId)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: buckets => { list.buckets = buckets; list.loading = false; },
                // Credentials without ListAllMyBuckets are ordinary; the name can still be typed.
                error: () => { list.loading = false; list.failed = true; }
            });
    }

    private foldersUnder(connectionId: string, bucket: string, parent: string): Observable<string[]> {
        const cacheKey = JSON.stringify([connectionId, bucket, parent]);
        let folders = this.folderLists.get(cacheKey);
        if (!folders) {
            const scope = { connectionId, rootId: bucket, ...this.connectorOf(connectionId) };
            folders = this.connectors.for(scope).list(scope, parent, { foldersOnly: true }).pipe(
                map(objects => objects.map(object => object.key).filter(key => !!key && key.endsWith('/'))),
                // A bucket the credentials cannot list still takes a typed folder; the next
                // keystroke asks again rather than reading a cached failure.
                catchError(() => {
                    this.folderLists.delete(cacheKey);
                    return of<string[]>([]);
                }),
                shareReplay(1));
            this.folderLists.set(cacheKey, folders);
        }
        return folders;
    }

    /** On a connection shared with the caller, the level each row's place caps the token at, when
     *  that is below what the token's permissions need — judged at the row's bucket and folder, since
     *  one share can grant READ in one folder and FULL in another. */
    private computeSharedCeilings(): SharedCeiling[] {
        const levelNeeded = shareLevelNeeded(this.filePermissions);
        return this.places.getRawValue().map((draft: McpScopeDraft) => {
            const grants = this.connectionOptions.find(option => option.value === draft.connectionId)?.grants;
            if (!grants) return null;
            const floor = sharedFloor(grants, draft);
            if (levelCovers(floor.level, levelNeeded)) return null;
            return { ...floor, usable: floor.level !== 'NONE' && anyPermissionWorksAt(this.filePermissions, floor.level) };
        });
    }

    private outsideScope(draft: McpScopeDraft): boolean {
        const scope = this.scopeOf(draft.connectionId);
        return !!scope && ((draft.bucket ?? '').trim() !== scope.bucket
            || !normalizeKeyPrefix(draft.keyPrefix).startsWith(scope.prefix));
    }

    private computePlaceErrors(): (string | null)[] {
        const drafts: McpScopeDraft[] = this.places.getRawValue();
        const duplicates = duplicateIndexes(drafts);
        return drafts.map((draft, index) => {
            const error: PlaceError | null = draftError(draft)
                ?? (this.single && !(draft.bucket ?? '').trim() ? 'bucketRequired' : null)
                ?? (this.outsideScope(draft) ? 'outsideScope' : null);
            if (error) return PLACE_ERROR_TEXT[error];
            return duplicates.has(index) ? 'This place is already listed above.' : null;
        });
    }

    /**
     * What to send: empty for every connection, the places otherwise, or null when a row would be
     * refused or none is listed, which also shows why.
     */
    scopesForRequest(): McpTokenScope[] | null {
        if (!this.isScoped) return [];
        this.placesSubmitted = true;
        this.placeErrors = this.computePlaceErrors();
        if (this.places.length === 0 || this.placeErrors.some(error => error)) return null;
        return this.places.getRawValue().map(toTokenScope);
    }

    /** The one place of a `single` picker, or null when it would be refused, which also shows why. */
    placeForRequest(): McpTokenScope | null {
        return this.scopesForRequest()?.[0] ?? null;
    }
}
