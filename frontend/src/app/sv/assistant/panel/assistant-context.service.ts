import { DestroyRef, Injectable, signal } from '@angular/core';
import { Subscription } from 'rxjs';
import { isArchivePath, splitArchivePath } from '../../storage-manager/common/archive/archive-path';
import { onAccount, sameScopedStorage, scopeRoot } from '../../storage-manager/common/connection-scope';
import { parentOf } from '../../storage-manager/common/explorer-item';
import { addTrailingSlashIfStringIsNotEmpty } from '../../storage-manager/common/key-path';
import { isObjectStorageConnector } from '../../storage-manager/connectors/connector-scheme';
import { providerLacksVersioning } from '@stream-vessel/s3-endpoint-kit';
import { Connection, isS3Connection } from '../../storage-manager/service/dto/connection';
import { DynamicS3ConnectionService } from '../../storage-manager/service/dynamic-s3-connection.service';
import { ExplorerPanesService } from '../../storage-manager/service/explorer-panes.service';
import { ExplorerToolbarSlotRegistry } from '../../storage-manager/service/explorer-toolbar-slot-registry.service';
import { ExplorerView } from './api/assistant-api.types';
import { NotedProvider, notedProviderOf } from './confirm-change/storage-class-notes';

/** At most this many selected keys go with a run (the server's `ExplorerView.selectedKeys`). */
const MAX_SELECTED_KEYS = 100;

export const CONNECTIONS_RETRY_MS = 30_000;

/** The place on screen; the selected keys are read only when a run starts (`runView`). */
export type PlaceView = Omit<ExplorerView, 'selectedKeys'>;

/** `ready` only on an S3 or Azure connection on the account, with a bucket open. */
export type AssistantPlace =
    | { state: 'ready'; view: PlaceView; connectionName: string; owned: boolean; selectionCount: number }
    | { state: 'no-bucket' }
    | { state: 'unsupported'; connectionName: string };

/** A folder id as the assistant names it: inside an archive, the folder that holds the archive. */
function folderOutsideArchive(prefix: string): string {
    const archive = splitArchivePath(prefix);
    return archive ? parentOf(archive.archiveKey) : prefix;
}

/**
 * The dock calls `refresh()` on each of its checks, which follows every way the place changes
 * (focus, navigation, selection, a view switch) without a stream for each.
 */
@Injectable()
export class AssistantContextService {

    readonly place = signal<AssistantPlace>({ state: 'no-bucket' }, {
        equal: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    });

    /** Set by the dock: the tree-table has no folder on screen, so the place is the connection's root. */
    treeTable = false;

    private readonly connections = signal(new Map<string, Connection>());
    private reading: Subscription | null = null;
    /** Ids already read for: a connection missing from a fresh list is not read for again. */
    private readFor = new Set<string>();
    /** After a failed read, no other until then: the dock samples on every check. */
    private readAfter = 0;

    constructor(
        private panes: ExplorerPanesService,
        private registry: ExplorerToolbarSlotRegistry,
        private connectionService: DynamicS3ConnectionService,
        destroyRef: DestroyRef,
    ) {
        destroyRef.onDestroy(() => this.reading?.unsubscribe());
    }

    /** Null until the connection list has it. */
    owns(connectionId: string): boolean | null {
        const connection = this.connections().get(connectionId);
        return connection ? connection.owned !== false : null;
    }

    /** The connection's provider documents no bucket versioning; false while unknown, or not an S3 connection. */
    lacksVersioning(connectionId: string): boolean {
        const connection = this.connections().get(connectionId);
        return !!connection && isS3Connection(connection) && providerLacksVersioning(connection.serviceEndpoint);
    }

    /** The connection's provider, where the storage class notes know it; null for an unknown connection. */
    notedProvider(connectionId: string): NotedProvider | null {
        const connection = this.connections().get(connectionId);
        return !!connection && isS3Connection(connection) ? notedProviderOf(connection.serviceEndpoint) : null;
    }

    nameOf(connectionId: string): string | null {
        return this.connections().get(connectionId)?.connectionName ?? null;
    }

    refresh(): void {
        this.place.set(this.sample());
        const id = this.panes.panes.find(pane => pane.id === this.panes.focusedId)?.storageDescriptor?.connectionId;
        if (id && !this.connections().has(id)) this.readConnections(id);
    }

    /** What a run carries: the place, sampled now, with the keys selected there. */
    runView(): ExplorerView | null {
        this.refresh();
        const place = this.place();
        return place.state === 'ready' ? { ...place.view, selectedKeys: this.selectedKeys() } : null;
    }

    /** Up to 100 selected keys of the focused pane, none inside an archive. */
    private selectedKeys(): string[] {
        const paneId = this.panes.focusedId;
        const target = this.registry.actionTargetFor(paneId);
        const keys: string[] = [];
        if (!target || this.registry.selectionCount(paneId) === 0) return keys;
        for (const row of target.rows()) {
            if (keys.length === MAX_SELECTED_KEYS) break;
            if (!isArchivePath(row.item.id)) keys.push(row.item.id);
        }
        return keys;
    }

    /** Cheap enough for every check of the dock: no rows are read. */
    private sample(): AssistantPlace {
        const paneId = this.panes.focusedId;
        const pane = this.panes.panes.find(candidate => candidate.id === paneId);
        const sd = pane?.storageDescriptor;
        if (!sd?.connectionId || !sd.rootId) {
            return { state: 'no-bucket' };
        }
        const connection = this.connections().get(sd.connectionId);
        const connectionName = connection?.connectionName ?? '';
        // A packaged app has connections of the device's too: nothing of one may go to the server.
        if (!isObjectStorageConnector(sd.connector) || !onAccount(sd)) {
            return { state: 'unsupported', connectionName };
        }

        // Folder and item ids are absolute already: they hold a scoped connection's root.
        const target = this.registry.actionTargetFor(paneId);
        const destination = target?.destination() ?? null;
        const shown = destination && sameScopedStorage(destination.storageDescriptor, sd) ? destination.prefix : pane.prefix;
        const folder = (this.treeTable ? '' : shown) || scopeRoot(sd);
        const prefix = addTrailingSlashIfStringIsNotEmpty(folderOutsideArchive(folder));

        return {
            state: 'ready',
            view: { connectionId: sd.connectionId, bucket: sd.rootId, prefix },
            connectionName,
            owned: this.owns(sd.connectionId) ?? true,
            selectionCount: this.registry.selectionCount(paneId),
        };
    }

    /** Reads the user's connections, once for each id missing from them; an answer samples again. */
    private readConnections(id: string): void {
        if (this.reading || this.readFor.has(id) || Date.now() < this.readAfter) return;
        this.readFor.add(id);
        this.reading = this.connectionService.getConnections(true).subscribe({
            next: list => this.connections.set(new Map(list.filter(c => c.connectionId).map(c => [c.connectionId, c]))),
            error: () => {
                this.reading = null;
                this.readFor.clear();
                this.readAfter = Date.now() + CONNECTIONS_RETRY_MS;
            },
            complete: () => {
                this.reading = null;
                this.refresh();
            },
        });
        if (this.reading.closed) this.reading = null;
    }
}
