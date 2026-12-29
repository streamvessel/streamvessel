import { Injectable, NgZone } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { ConnectionScope, scopeRoot } from "../common/connection-scope";
import { ExplorerView } from '../component/file-explorer/file-explorer-types';
import { KeyValueChange, KeyValueStorage } from "../../../service/runtime/key-value-storage";
import { ConnectorId } from '../connectors/connector-id';
import { PlacePermission } from '../common/access-level';


// Version 2 holds a folder's address; version 1 held its joined labels, a different string
// on a scoped connection. Reading one as the other lists the wrong folder, so the retired
// key is only ever evicted.
const EXPANDED_PATHS_PREFIX = 'es2_:';
const LEGACY_EXPANDED_PATHS_PREFIX = 'es_:';
const CURRENT_CONNECTION_BUCKET_PREFIX = 'bucket_';
const CURRENT_CONNECTION_PREFIX = 'connection';
const SCAN_ALWAYS_PREFIX = 'scan_always_';
const ACTIVE_VIEW_KEY = 'explorer_view';
const CURRENT_PREFIX_KEY_PREFIX = 'current_prefix_';
const WORKSPACE_KEY = 'explorer_workspace';

export interface PersistedPane {
    connectionId: string;
    connector?: ConnectorId;
    rootId: string;
    rootPrefix?: string;
    /** null is unrestricted. Absent means unknown, which restores as read-only. Wider than
     *  AccessLevel: a read-only connector's ceiling is NONE, and a record written before
     *  that existed simply never carries it. */
    permission?: PlacePermission | null;
    canManageAccess?: boolean;
    prefix?: string;
    /** The folder pane's share of the split, as a percentage. Absent means the default. */
    folderPaneSize?: number;
    /** The share to go back to once the pane after this one closes (`ExplorerPane.folderPaneSizeAlone`). */
    folderPaneSizeAlone?: number;
    /** This pane's share of the row. Absent means an equal share. */
    weight?: number;
}

export interface PersistedWorkspace {
    panes: PersistedPane[];
    focusedIndex: number;
}

/** Drops the panes `dead` selects, keeping focus on the pane it was on. null when none survive. */
function withoutPanes(workspace: PersistedWorkspace,
                      dead: (pane: PersistedPane) => boolean): PersistedWorkspace | null {
    const panes = workspace.panes.filter(pane => !dead(pane));
    if (panes.length === workspace.panes.length) {
        return workspace;
    }
    if (panes.length === 0) {
        return null;
    }
    // A stored index is unvalidated: anything non-integer would be written straight back
    // out, and NaN then costs the whole workspace on the next restore.
    const from = Number.isInteger(workspace.focusedIndex) ? workspace.focusedIndex : 0;
    const focused = workspace.panes[from];
    // filter() preserves object identity, so indexOf follows the focused pane to its new
    // position instead of leaving focus on whatever slid into the slot.
    const focusedIndex = focused && !dead(focused)
        ? panes.indexOf(focused)
        : Math.min(from, panes.length - 1);
    return { panes, focusedIndex };
}

/**
 * Explorer UI state (expanded tree paths, current connection/bucket selection,
 * scan-continue preference), persisted through the KeyValueStorage runtime
 * seam (chrome.storage.local in the extension, namespaced localStorage on the
 * web).
 *
 * Reads must stay synchronous — isPathExpanded runs inside the tree-build loop
 * — so all state is mirrored in an in-memory snapshot hydrated once at
 * construction. Writes update the snapshot synchronously and persist to
 * KeyValueStorage fire-and-forget.
 *
 * Invariant: the earliest read is BucketSelectorComponent.ngOnInit, which
 * awaits whenReady() before consulting state; every other read site is
 * causally downstream of its bucketSelect emission.
 */
@Injectable({
    providedIn: 'root'
})
export class S3StateService {

    private readonly snapshot = new Map<string, unknown>();
    private readonly ready: Promise<void>;
    // Non-null while hydration is in flight: external changes buffer here and
    // are applied after the (older) hydration result, so they win.
    private pendingChanges: KeyValueChange[] | null = [];
    /** Connections deleted this session. See saveWorkspace. */
    private readonly clearedConnections = new Set<string>();

    constructor(private storage: KeyValueStorage, private zone: NgZone) {
        // Subscribe before hydration starts so no external write can slip
        // between the storage snapshot read and the subscription attaching.
        this.subscribeToExternalChanges();
        this.ready = this.hydrate();
    }

    whenReady(): Promise<void> {
        return this.ready;
    }

    saveExpandedPath(storageDescriptor: ConnectionScope, path: string) {
        const key = this.createPathsKey(storageDescriptor);
        const paths = this.getPaths(key);
        if (paths.findIndex((el) => el === path) === -1) {
            paths.push(path)
            this.savePaths(key, paths);
        }
    }

    removeExpandedPath(storageDescriptor: ConnectionScope, path: string) {
        const key = this.createPathsKey(storageDescriptor);
        const paths = this.getPaths(key);
        this.savePaths(key, paths.filter(stored => stored !== path))
    }

    isPathExpanded(storageDescriptor: ConnectionScope, path: string) {
        return this.getAllExpandedPaths(storageDescriptor).findIndex(el => path === el) !== -1
    }

    getAllExpandedPaths(storageDescriptor: ConnectionScope): string[] {
        return this.getPaths(this.createPathsKey(storageDescriptor));
    }

    saveConnection(value: string) {
        this.persistSet(CURRENT_CONNECTION_PREFIX, value);
    }

    saveBucket(connectionId: string, bucket: string) {
        this.persistSet(CURRENT_CONNECTION_BUCKET_PREFIX + connectionId, bucket);
    }

    getCurrentConnection(): string | null {
        return (this.snapshot.get(CURRENT_CONNECTION_PREFIX) as string) ?? null;
    }

    getCurrentBucket(connectionId: string): string | null {
        return (this.snapshot.get(CURRENT_CONNECTION_BUCKET_PREFIX + connectionId) as string) ?? null;
    }

    private readonly activeViewSubject = new Subject<ExplorerView>();

    /** Each view saved, so a mounted shell follows a choice made elsewhere (a folder opened from beside the panes). */
    readonly activeView$: Observable<ExplorerView> = this.activeViewSubject.asObservable();

    saveActiveView(view: ExplorerView): void {
        this.persistSet(ACTIVE_VIEW_KEY, view);
        this.activeViewSubject.next(view);
    }

    /** Null when the user has never chosen. The default depends on the screen, which is not
     *  something this layer can see, so the caller settles it. */
    getActiveView(): ExplorerView | null {
        const stored = this.snapshot.get(ACTIVE_VIEW_KEY);
        return stored === 'explorer' || stored === 'tree-table' ? stored : null;
    }

    // ExplorerPanesService outlives the explorer route, so its pane list can offer back
    // a connection this service has already pruned. Writing that resurrects it.
    saveWorkspace(workspace: PersistedWorkspace): void {
        const live = this.clearedConnections.size === 0
            ? workspace
            : withoutPanes(workspace, pane => this.clearedConnections.has(pane.connectionId));
        if (!live) {
            this.removeWorkspace();
            return;
        }
        this.persistSet(WORKSPACE_KEY, live);
    }

    getWorkspace(): PersistedWorkspace | null {
        return (this.snapshot.get(WORKSPACE_KEY) as PersistedWorkspace) ?? null;
    }

    private removeWorkspace(): void {
        this.persistRemove(WORKSPACE_KEY);
    }

    saveCurrentPrefix(storageDescriptor: ConnectionScope, prefix: string): void {
        this.persistSet(this.createCurrentPrefixKey(storageDescriptor), prefix);
    }

    getCurrentPrefix(storageDescriptor: ConnectionScope): string {
        return (this.snapshot.get(this.createCurrentPrefixKey(storageDescriptor)) as string) ?? '';
    }

    repointFolder(storageDescriptor: ConnectionScope, from: string, to: string): void {
        const key = this.createPathsKey(storageDescriptor);
        const paths = this.getPaths(key);
        if (paths.some(path => path.startsWith(from))) {
            const moved = paths.map(path => path.startsWith(from) ? to + path.slice(from.length) : path);
            this.savePaths(key, [...new Set(moved)]);
        }
        const current = this.getCurrentPrefix(storageDescriptor);
        if (current.startsWith(from)) {
            this.saveCurrentPrefix(storageDescriptor, to + current.slice(from.length));
        }
    }

    saveAlwaysContinueScan(connectionId: string, value: boolean): void {
        const key = this.alwaysContinueKey(connectionId);
        if (value) {
            this.persistSet(key, true);
        } else {
            this.persistRemove(key);
        }
    }

    getAlwaysContinueScan(connectionId: string): boolean {
        return this.snapshot.get(this.alwaysContinueKey(connectionId)) === true;
    }

    // Re-keys every stored trace of a connection onto a new id. Unlike the other writers this
    // awaits storage and rejects on failure, so the caller can hold back the delete that would
    // erase whatever did not make it across.
    async copyConnectionState(oldId: string, newId: string): Promise<void> {
        await this.ready;
        const moves = new Map<string, unknown>();
        const prefixes: [string, string][] = [
            [EXPANDED_PATHS_PREFIX + oldId + ':', EXPANDED_PATHS_PREFIX + newId + ':'],
            [this.currentPrefixKeyPrefix(oldId), this.currentPrefixKeyPrefix(newId)],
        ];
        for (const [oldPrefix, newPrefix] of prefixes) {
            // Union with a live scan, as the clear does: another context may hold keys this one never saw.
            const stored = await this.storage.getAllWithPrefix(oldPrefix);
            const keys = new Set<string>([
                ...[...this.snapshot.keys()].filter(key => key.startsWith(oldPrefix)),
                ...Object.keys(stored),
            ]);
            keys.forEach(key => moves.set(newPrefix + key.slice(oldPrefix.length),
                this.snapshot.has(key) ? this.snapshot.get(key) : stored[key]));
        }

        const scalars: [string, string][] = [
            [CURRENT_CONNECTION_BUCKET_PREFIX + oldId, CURRENT_CONNECTION_BUCKET_PREFIX + newId],
            [this.alwaysContinueKey(oldId), this.alwaysContinueKey(newId)],
        ];
        for (const [oldKey, newKey] of scalars) {
            if (this.snapshot.has(oldKey)) {
                moves.set(newKey, this.snapshot.get(oldKey));
            }
        }
        if (this.snapshot.get(CURRENT_CONNECTION_PREFIX) === oldId) {
            moves.set(CURRENT_CONNECTION_PREFIX, newId);
        }

        const workspace = this.getWorkspace();
        if (workspace) {
            moves.set(WORKSPACE_KEY, {
                ...workspace,
                panes: workspace.panes.map(pane =>
                    pane.connectionId === oldId ? { ...pane, connectionId: newId } : pane),
            });
        }

        moves.forEach((value, key) => this.snapshot.set(key, value));
        await Promise.all([...moves].map(([key, value]) => this.storage.set(key, value)));
    }

    /** Lifts saveWorkspace's block on a connection this session cleared, now that a listing
     *  holds it again (a share granted again keeps its id). Answers whether it was blocked. */
    reviveConnection(connectionId: string): boolean {
        return this.clearedConnections.delete(connectionId);
    }

    // Evicts everything keyed to a deleted connection: its expanded-path
    // entries, remembered bucket, scan preference, the current-connection
    // pointer if it points at the deleted id, and its panes in the saved workspace.
    async clearConnectionState(connectionId: string): Promise<void> {
        this.clearedConnections.add(connectionId);
        await this.ready;
        const expandedPrefix = EXPANDED_PATHS_PREFIX + connectionId + ':';
        const legacyPrefix = LEGACY_EXPANDED_PATHS_PREFIX + connectionId + ':';
        const folderPrefix = this.currentPrefixKeyPrefix(connectionId);
        // Union the snapshot with a live storage scan: another context may
        // have written expanded-path (or per-bucket folder) keys this context
        // never observed.
        const stored = await Promise.all(
            [expandedPrefix, legacyPrefix, folderPrefix].map(prefix =>
                this.storage.getAllWithPrefix(prefix).catch(err => {
                    console.error('Failed to scan state for', connectionId, err);
                    return {} as Record<string, unknown>;
                })
            )
        );
        const keys = new Set<string>([
            ...[...this.snapshot.keys()].filter(key =>
                key.startsWith(expandedPrefix) || key.startsWith(legacyPrefix)
                || key.startsWith(folderPrefix)),
            ...stored.flatMap(entries => Object.keys(entries)),
            CURRENT_CONNECTION_BUCKET_PREFIX + connectionId,
            this.alwaysContinueKey(connectionId),
        ]);
        if (this.snapshot.get(CURRENT_CONNECTION_PREFIX) === connectionId) {
            keys.add(CURRENT_CONNECTION_PREFIX);
        }
        keys.forEach(key => this.snapshot.delete(key));
        const workspace = this.getWorkspace();
        try {
            if (workspace) {
                const pruned = withoutPanes(workspace, pane => pane.connectionId === connectionId);
                if (!pruned) {
                    this.removeWorkspace();
                } else if (pruned !== workspace) {
                    this.saveWorkspace(pruned);
                }
            }
        } catch (err) {
            // getWorkspace() is an unchecked cast, and a throw here would abandon the removals below.
            console.error('Failed to prune the explorer workspace', err);
        }
        await Promise.all([...keys].map(key =>
            this.storage.remove(key).catch(err => console.error('Failed to remove', key, err))
        ));
    }

    private static isManagedKey(key: string): boolean {
        return key === CURRENT_CONNECTION_PREFIX
            || key === ACTIVE_VIEW_KEY
            || key === WORKSPACE_KEY
            || key.startsWith(EXPANDED_PATHS_PREFIX)
            || key.startsWith(LEGACY_EXPANDED_PATHS_PREFIX)
            || key.startsWith(CURRENT_CONNECTION_BUCKET_PREFIX)
            || key.startsWith(SCAN_ALWAYS_PREFIX)
            || key.startsWith(CURRENT_PREFIX_KEY_PREFIX);
    }

    // Never rejects: a storage failure degrades to an empty (or partial)
    // snapshot instead of bricking every consumer gated on whenReady().
    private async hydrate(): Promise<void> {
        try {
            const all = await this.storage.getAllWithPrefix('');
            for (const [key, value] of Object.entries(all)) {
                if (S3StateService.isManagedKey(key)) {
                    this.snapshot.set(key, value);
                }
            }
            this.sweepLegacyLocalStorage();
        } catch (err) {
            console.error('Failed to hydrate S3 explorer state', err);
        } finally {
            const buffered = this.pendingChanges ?? [];
            this.pendingChanges = null;
            buffered.forEach(change => this.applyExternalChange(change));
        }
    }

    // Earlier versions wrote this state directly to localStorage. That
    // channel is abandoned (state deliberately starts fresh in
    // KeyValueStorage); just clear the leftover keys. Safe on the web target
    // because WebKeyValueStorage namespaces its keys under 'kv:', so legacy
    // keys never alias seam-managed ones.
    private sweepLegacyLocalStorage(): void {
        const legacyKeys: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (S3StateService.isManagedKey(key)) {
                legacyKeys.push(key);
            }
        }
        legacyKeys.forEach(key => localStorage.removeItem(key));
    }

    // Keeps the snapshot fresh when ANOTHER context writes (a second
    // extension tab or web tab): without this, a stale snapshot would clobber
    // the other context's expanded paths on the next read-modify-write. The
    // extension backend also echoes this context's own writes — applying an
    // echo is a no-op since the snapshot already holds the same value.
    // Outside the Angular zone: a change only updates the snapshot, which nothing draws from
    // directly, and in the zone every write anywhere, this tab's echoed own, would be a pass.
    private subscribeToExternalChanges(): void {
        this.zone.runOutsideAngular(() => this.storage.onChangedWithPrefix('').subscribe(change => {
            if (!S3StateService.isManagedKey(change.key)) {
                return;
            }
            if (this.pendingChanges) {
                this.pendingChanges.push(change);
                return;
            }
            this.applyExternalChange(change);
        }));
    }

    private applyExternalChange(change: KeyValueChange): void {
        if (change.value === undefined) {
            this.snapshot.delete(change.key);
        } else {
            this.snapshot.set(change.key, change.value);
        }
    }

    private getPaths(key: string): string[] {
        const paths = this.snapshot.get(key);
        return Array.isArray(paths) ? [...paths] : [];
    }

    private savePaths(key: string, paths: string[]) {
        this.persistSet(key, paths);
    }

    // The scope root is part of the key because the values are absolute addresses: narrowing
    // or moving a connection's root would otherwise restore folders from where it used to be.
    private createPathsKey(storageDescriptor: ConnectionScope) {
        const root = scopeRoot(storageDescriptor);
        return EXPANDED_PATHS_PREFIX + storageDescriptor.connectionId + ':'
            + storageDescriptor.rootId + (root ? ':' + root : '');
    }

    private alwaysContinueKey(connectionId: string): string {
        return SCAN_ALWAYS_PREFIX + connectionId;
    }

    private createCurrentPrefixKey(storageDescriptor: ConnectionScope): string {
        return this.currentPrefixKeyPrefix(storageDescriptor.connectionId) + storageDescriptor.rootId;
    }

    // Shared by createCurrentPrefixKey and clearConnectionState so per-bucket
    // folder state is evicted with the connection it belongs to.
    private currentPrefixKeyPrefix(connectionId: string): string {
        return CURRENT_PREFIX_KEY_PREFIX + connectionId + ':';
    }

    private persistSet(key: string, value: unknown): void {
        this.snapshot.set(key, value);
        void this.storage.set(key, value).catch(err => console.error('Failed to persist', key, err));
    }

    private persistRemove(key: string): void {
        this.snapshot.delete(key);
        void this.storage.remove(key).catch(err => console.error('Failed to remove', key, err));
    }
}
