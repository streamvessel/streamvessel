import { Injectable, InjectionToken } from '@angular/core';
import { BehaviorSubject, Observable, Subject } from 'rxjs';
import { ConnectionScope, sameScopedStorage } from '../common/connection-scope';
import { AnalyticsService } from '../../../service/analytics.service';
import { PersistedPane, S3StateService } from './s3-state.service';

export interface ExplorerPane {
    id: string;
    storageDescriptor: ConnectionScope | null;
    /** Undefined until this pane navigates: only then does it outrank the root's own memory. */
    prefix?: string;
    /** The folder pane's share of the split, as a percentage. Absent means the default. */
    folderPaneSize?: number;
    /**
     * What `folderPaneSize` was before a pane added beside this one narrowed it and raised the share
     * to keep the folder pane's width. Put back once this is the only pane again.
     */
    folderPaneSizeAlone?: number;
    /** This pane's share of the row. Absent means an equal share. */
    weight?: number;
}

/**
 * An item a pane is asked to show, once it has the storage on screen: the folder an id names, or
 * the folder a file lives in with the file selected, and opened when `view` is set. `id` is as a
 * link names it, absolute, and may be a folder written without its slash.
 */
export interface PaneReveal {
    paneId: string;
    scope: ConnectionScope;
    id: string;
    view: boolean;
    /** When it was asked: one its pane never took in REVEAL_TTL_MS is dropped, not acted on later. */
    at: number;
}

/**
 * How long a reveal waits for its pane. A storage that never lists, or a pane the cap hides,
 * would otherwise act on it when the user reaches that storage themselves, viewer and all.
 */
export const REVEAL_TTL_MS = 15_000;

/** Which pane a view is mounted in. Absent where a view renders outside one. */
export const PANE_ID = new InjectionToken<string>('PANE_ID');

export const MIN_PANE_WIDTH = 520;

/** The folder pane's share of a pane that remembers none, as a percentage. */
export const FOLDER_PANE_DEFAULT = 28;

/** How the row is shared out as a pane is added: a share per pane, the new one last. */
export interface NewPaneRoom {
    weights: readonly number[];
    /** How many times narrower the pane before the new one gets. */
    narrowed: number;
}

@Injectable()
export class ExplorerPanesService {

    private paneList: ExplorerPane[] = [newPane()];

    private maxPanes = 1;

    // The one member that has to be a stream: the shell resubscribes its toolbar
    // outlet whenever focus moves. Everything else the template reads is a getter.
    private readonly focusedIdSubject = new BehaviorSubject<string>(this.paneList[0].id);

    readonly focusedId$: Observable<string> = this.focusedIdSubject.asObservable();

    private replaced = false;

    /** Focus a cap took away, so lifting the cap can hand it back. */
    private displacedFocus: string | null = null;

    readonly whenHydrated: Promise<void>;

    private readonly forgottenSubject = new Subject<string>();

    /** A connection forgetConnection just emptied the panes of: a selector still showing it
     *  must stop offering its buckets. */
    readonly connectionForgotten$: Observable<string> = this.forgottenSubject.asObservable();

    /**
     * The one reveal waiting for its pane, held rather than fired: a pane turning from the
     * tree-table to the Explorer view mounts its file list after the request, and a storage change
     * lands on the next change detection. The pane takes it (`takeReveal`) when it acts on it.
     */
    private readonly revealSubject = new BehaviorSubject<PaneReveal | null>(null);

    readonly reveal$: Observable<PaneReveal | null> = this.revealSubject.asObservable();

    /**
     * The room beside what the last pane shows, measured by the shell, which draws the row. Null
     * where it holds no pane: the new one then takes an equal share.
     */
    roomForNewPane: () => NewPaneRoom | null = () => null;

    constructor(private state: S3StateService, private analytics: AnalyticsService) {
        this.whenHydrated = this.hydrate();
    }

    // Never rejects: the shell holds the pane row closed until this settles, so a
    // rejection would leave the explorer blank on every load.
    private async hydrate(): Promise<void> {
        await this.state.whenReady();
        // An explicit open that landed while this was suspended outranks the stored workspace.
        if (this.replaced) {
            return;
        }
        try {
            const stored = this.state.getWorkspace();
            if (!stored || stored.panes.length === 0) {
                return;
            }
            const index = Math.min(Math.max(stored.focusedIndex, 0), stored.panes.length - 1);
            this.paneList = stored.panes.map(toPane);
            this.focusedIdSubject.next(this.paneList[index].id);
        } catch (err) {
            console.error('Failed to restore the explorer workspace', err);
            this.paneList = [newPane()];
            this.focusedIdSubject.next(this.paneList[0].id);
        }
    }

    private persist(): void {
        const resolved = this.paneList.filter(pane => pane.storageDescriptor);
        if (resolved.length === 0) {
            return;
        }
        const panes = resolved.map(toPersisted);
        // A cap moves focus off the pane it hides, and this is the only record a cold
        // start reads: storage must keep naming the pane the user picked.
        const intended = resolved.some(pane => pane.id === this.displacedFocus)
            ? this.displacedFocus
            : this.focusedId;
        this.state.saveWorkspace({
            panes,
            focusedIndex: Math.max(0, resolved.findIndex(pane => pane.id === intended)),
        });
    }

    get panes(): ExplorerPane[] { return this.paneList; }

    get focusedId(): string { return this.focusedIdSubject.value; }

    get renderedPanes(): ExplorerPane[] { return this.paneList.slice(0, this.maxPanes); }

    get canAdd(): boolean { return this.paneList.length < this.maxPanes; }

    add(): void {
        if (!this.canAdd) {
            return;
        }
        const focused = this.paneList.find(pane => pane.id === this.focusedId);
        const sd = focused?.storageDescriptor;
        // The whole descriptor, scope included: dropping rootPrefix listed the bucket
        // root of a connection that was scoped away from it.
        const pane = newPane(sd ? { ...sd } : null, focused?.prefix);
        this.paneList = this.withPane(pane);
        this.focusedIdSubject.next(pane.id);
        this.persist();
        this.analytics.trackPaneAdded(this.paneList.length);
    }

    /** The panes with `added` after the last, which keeps its width and its folder pane's where there is room. */
    private withPane(added: ExplorerPane): ExplorerPane[] {
        const room = this.roomForNewPane();
        if (!room) {
            if (this.paneList.every(pane => pane.weight === undefined)) {
                return [...this.paneList, added];
            }
            // The mean, not 1: closing panes leaves the others with shares that no longer average 1.
            const mean = this.paneList.reduce((sum, pane) => sum + (pane.weight ?? 1), 0) / this.paneList.length;
            return [...this.paneList, { ...added, weight: mean }];
        }
        const last = this.paneList.length - 1;
        return [...this.paneList, added].map((pane, i) => {
            const sized = { ...pane, weight: room.weights[i] };
            if (i !== last) {
                return sized;
            }
            const size = pane.folderPaneSize ?? FOLDER_PANE_DEFAULT;
            return {
                ...sized,
                folderPaneSize: Math.min(100, size * room.narrowed),
                folderPaneSizeAlone: pane.folderPaneSizeAlone ?? size,
            };
        });
    }

    remove(id: string): void {
        if (this.paneList.length <= 1) {
            return;
        }
        const index = this.paneList.findIndex(pane => pane.id === id);
        if (index < 0) {
            return;
        }
        this.paneList = this.paneList.filter(pane => pane.id !== id);
        if (this.paneList.length === 1) {
            this.paneList = this.paneList.map(({ folderPaneSizeAlone, ...pane }) =>
                folderPaneSizeAlone === undefined ? pane : { ...pane, folderPaneSize: folderPaneSizeAlone });
        }
        if (this.displacedFocus === id) {
            this.displacedFocus = null;
        }
        if (this.focusedId === id) {
            this.focusedIdSubject.next(this.paneList[Math.max(0, index - 1)].id);
        }
        this.persist();
        this.analytics.trackPaneRemoved(this.paneList.length);
    }

    focus(id: string): void {
        if (this.paneList.some(pane => pane.id === id)) {
            this.displacedFocus = null;
            this.focusedIdSubject.next(id);
            this.persist();
        }
    }

    // Deliberately does not persist: the caller has already written the stored workspace under
    // the new id, and this list may be staler.
    rewriteConnectionId(oldId: string, newId: string): void {
        this.paneList = this.paneList.map(pane => pane.storageDescriptor?.connectionId === oldId
            ? { ...pane, storageDescriptor: { ...pane.storageDescriptor, connectionId: newId } }
            : pane);
    }

    /** Every connection a pane is open on, hidden panes included. */
    connectionIds(): string[] {
        const ids = this.paneList.map(pane => pane.storageDescriptor?.connectionId);
        return [...new Set(ids.filter((id): id is string => !!id))];
    }

    /**
     * Empties every pane open on a connection that no longer exists, and answers whether any
     * pane named it. Once it returns true no pane does, so the next selector to find the same
     * connection missing does nothing. Deliberately does not persist:
     * the caller prunes the stored workspace through S3StateService.clearConnectionState,
     * which also keeps later writes from restoring it.
     */
    forgetConnection(connectionId: string): boolean {
        if (!this.connectionIds().includes(connectionId)) {
            return false;
        }
        this.paneList = this.paneList.map(pane => pane.storageDescriptor?.connectionId === connectionId
            ? { ...pane, storageDescriptor: null, prefix: undefined }
            : pane);
        this.forgottenSubject.next(connectionId);
        return true;
    }

    /** A listing holds the connection again: panes on it may be saved once more. Writes the
     *  workspace if saving had been blocked, since a pane opened meanwhile was not saved. */
    reviveConnection(connectionId: string): void {
        if (this.state.reviveConnection(connectionId)) {
            this.persist();
        }
    }

    setDescriptor(id: string, sd: ConnectionScope | null): void {
        this.paneList = this.paneList.map(pane => pane.id === id
            ? { ...pane, storageDescriptor: sd, prefix: sameScopedStorage(pane.storageDescriptor, sd) ? pane.prefix : undefined }
            : pane);
        this.persist();
    }

    setPrefix(id: string, prefix: string): void {
        this.paneList = this.paneList.map(pane => pane.id === id ? { ...pane, prefix } : pane);
        this.persist();
    }

    setFolderPaneSize(id: string, folderPaneSize: number): void {
        // Set by hand, it is the size to keep, alone or not.
        this.paneList = this.paneList.map(pane =>
            pane.id === id ? { ...pane, folderPaneSize, folderPaneSizeAlone: undefined } : pane);
        this.persist();
    }

    /** `persist` is false for the frames of a drag and true once for its end: a move
     *  event per pixel would otherwise write the workspace on each one. */
    setWeights(weights: ReadonlyArray<{ id: string; weight: number }>, persist = true): void {
        const byId = new Map(weights.map(w => [w.id, w.weight]));
        this.paneList = this.paneList.map(pane =>
            byId.has(pane.id) ? { ...pane, weight: byId.get(pane.id) } : pane);
        if (persist) {
            this.persist();
        }
    }

    setMaxPanes(max: number): void {
        this.maxPanes = Math.max(1, max);
        const rendered = this.renderedPanes;
        // Hiding is not closing, so focus can be left on a pane that is no longer
        // rendered, stranding the toolbar on a pane the user cannot see.
        if (!rendered.some(pane => pane.id === this.focusedId)) {
            this.displacedFocus = this.focusedId;
            this.focusedIdSubject.next(rendered[rendered.length - 1].id);
            return;
        }
        if (this.displacedFocus && rendered.some(pane => pane.id === this.displacedFocus)) {
            this.focusedIdSubject.next(this.displacedFocus);
            this.displacedFocus = null;
        }
    }

    // An explicit connection open discards the workspace.
    replaceWith(connectionId: string): void {
        this.openAt({ connectionId, rootId: '' });
    }

    /**
     * replaceWith at a known root and folder, for an open that starts outside the explorer (a log
     * agent's folder). `prefix` is a folder id: absolute, slash-terminated, inside the scope. The
     * scope must carry the rootPrefix the bucket selector will emit, or the pane's folder is
     * discarded as another storage's.
     */
    openAt(scope: ConnectionScope, prefix?: string): void {
        this.revealSubject.next(null);
        this.replaced = true;
        this.paneList = [newPane({ ...scope }, prefix)];
        this.focusedIdSubject.next(this.paneList[0].id);
        this.persist();
    }

    /**
     * Shows a place in the focused pane, or in a new pane beside it, and keeps the rest of the
     * workspace: a link the user follows from beside the panes must not discard them. A new pane
     * the cap does not allow replaces the focused one instead.
     *
     * A place on the storage the focused pane already shows leaves the pane as it is, so the shell
     * keeps its view and `reveal` moves it in place: a new id would rebuild its listing, folder tree
     * and scroll for nothing. Another storage gets a pane drawn afresh, as its bucket selector reads
     * the storage only when it is made; the reveal waits for it.
     */
    showAt(scope: ConnectionScope, prefix: string | undefined, inNewPane: boolean,
           reveal: Omit<PaneReveal, 'paneId' | 'scope' | 'at'>): void {
        const index = this.paneList.findIndex(pane => pane.id === this.focusedId);
        this.replaced = true;
        const focused = this.paneList[index];
        if ((!inNewPane || !this.canAdd) && sameScopedStorage(focused.storageDescriptor, scope)) {
            this.requestReveal(focused.id, scope, reveal);
            return;
        }
        const shown = newPane({ ...scope }, prefix);
        if (inNewPane && this.canAdd) {
            this.paneList = this.withPane(shown);
            this.analytics.trackPaneAdded(this.paneList.length);
        } else {
            // A new id, so the shell draws the pane afresh; its size stays.
            const { weight, folderPaneSize, folderPaneSizeAlone } = focused;
            this.paneList = this.paneList.map((pane, i) => i === index
                ? { ...shown, ...(weight !== undefined ? { weight } : {}), ...(folderPaneSize !== undefined ? { folderPaneSize } : {}),
                    ...(folderPaneSizeAlone !== undefined ? { folderPaneSizeAlone } : {}) }
                : pane);
        }
        this.focusedIdSubject.next(shown.id);
        this.persist();
        this.requestReveal(shown.id, scope, reveal);
    }

    /** The reveal waiting for this pane, taken once it is acted on, so it is acted on once. */
    takeReveal(reveal: PaneReveal): void {
        if (this.revealSubject.value === reveal) {
            this.revealSubject.next(null);
        }
    }

    private requestReveal(paneId: string, scope: ConnectionScope, reveal: Omit<PaneReveal, 'paneId' | 'scope' | 'at'>): void {
        this.revealSubject.next({ ...reveal, paneId, scope: { ...scope }, at: Date.now() });
    }
}

function newPane(storageDescriptor: ConnectionScope | null = null, prefix?: string): ExplorerPane {
    return { id: crypto.randomUUID(), storageDescriptor, prefix };
}

function toPane(stored: PersistedPane): ExplorerPane {
    const { prefix, permission, folderPaneSize, folderPaneSizeAlone, weight, ...scope } = stored;
    return {
        id: crypto.randomUUID(),
        // null is unrestricted; absent is unknown, and unknown is not a licence to write.
        storageDescriptor: { ...scope, permission: permission === null ? undefined : (permission ?? 'READ') },
        ...(prefix !== undefined ? { prefix } : {}),
        ...(folderPaneSize !== undefined ? { folderPaneSize } : {}),
        ...(folderPaneSizeAlone !== undefined ? { folderPaneSizeAlone } : {}),
        ...(weight !== undefined ? { weight } : {}),
    };
}

function toPersisted(pane: ExplorerPane): PersistedPane {
    const { permission, ...scope } = pane.storageDescriptor!;
    return {
        ...scope,
        // null claims unrestricted, and absent is the unknown the reader fails closed on.
        ...(permission !== undefined ? { permission } : (scope.rootId ? { permission: null } : {})),
        ...(pane.prefix !== undefined ? { prefix: pane.prefix } : {}),
        ...(pane.folderPaneSize !== undefined ? { folderPaneSize: pane.folderPaneSize } : {}),
        ...(pane.folderPaneSizeAlone !== undefined ? { folderPaneSizeAlone: pane.folderPaneSizeAlone } : {}),
        ...(pane.weight !== undefined ? { weight: pane.weight } : {}),
    };
}
