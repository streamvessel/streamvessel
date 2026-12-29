import { inject, Injectable } from '@angular/core';
import { DeleteObjectEvent } from "./DeleteObjectEvent";
import { MessageService } from "primeng/api";
import { ExplorerItem, parentOf } from "../../common/explorer-item";
import {
    BehaviorSubject, catchError, defaultIfEmpty, defer, finalize, from, lastValueFrom, map, mergeMap, Observable, of,
    Subject, take, tap, throwError, toArray,
} from "rxjs";
import { FileCopyMoveService } from "../file-copy-move/file-copy-move.service";
import { ConnectorRegistry } from "../../connectors/connector-registry.service";
import { AnalyticsService } from '../../../../service/analytics.service';
import { DeleteConfirmService } from './delete-confirm.service';
import { DELETE_DELAY_MS, UndoService } from '../undo/undo.service';
import { PartialDeleteError } from "../../service/dto/partial-delete-error";
import { plural } from "../../common/plural";
import { BucketSearchService } from "../../search/bucket-search.service";
import { ConnectionScope, storageRef } from "../../common/connection-scope";
import { ExplorerChange, FoldersLeft } from "../../common/explorer-change";
import { DeletedPage, DeleteDeclinedError, DeleteStoppedError, DeleteSummary, StopSignal } from "../../service/dto/delete-summary";
import { UnsupportedByConnector } from "../../service/dto/unsupported-by-connector";
import { trashNameFor } from "../../connectors/connection-types";
import { AppMessagesService, summarizeError } from "../../../../service/app-messages.service";
import { fileEntry } from "../../common/explorer-entry";
import { S3Object } from "../../service/dto/s3-object";
import { DeletionProgress, deletionFailureText } from "../file-copy-move/transfer-progress/TransferProgressData";
import { FolderDeletions } from "./folder-deletions.service";
import { FolderDeleteState } from "./folder-delete-dialog.component";
import { PageFlush } from '../../common/page-flush';
import { isUserFacing } from '../../../../service/user-facing-error';
import { BucketVersioningStore } from '../../service/bucket-versioning-store.service';
import { historyAt, historyOffered, restorableNote } from '../version-history/version-history-access';

/** How many objects a folder delete took, where the storage says: S3 answers a DeleteSummary. */
function deletedCount(summary: unknown): number | null {
    const deleted = (summary as Partial<DeleteSummary> | null)?.deleted;
    return typeof deleted === 'number' ? deleted : null;
}

/** A bulk item's result. `failure` is absent when the item was deleted, and may itself be falsy. */
interface DeleteOutcome {
    failure?: unknown;
}

interface Sending {
    event: DeleteObjectEvent;
    /** Its rows already left for an Undo. */
    staged: boolean;
    deleted: number;
    /** Parents of deleted objects. */
    emptied: Set<string>;
    /** A folder went without the storage saying how many objects it held. */
    uncounted?: boolean;
    followed?: Followed;
}

/** A send its dialog follows. */
interface Followed {
    rows: DeletionProgress[];
    stop: { requested: boolean };
    /** Absent where the storage cannot stop a folder delete between pages. */
    requestStop?: () => void;
    changed: () => void;
}

@Injectable()
export class DeleteObjectService {

    private readonly changesSubject = new Subject<ExplorerChange>();
    readonly changes$: Observable<ExplorerChange> = this.changesSubject.asObservable();

    private readonly foldersLeftSubject = new Subject<FoldersLeft>();
    readonly foldersLeft$: Observable<FoldersLeft> = this.foldersLeftSubject.asObservable();

    constructor(private confirm: DeleteConfirmService,
                private storage: ConnectorRegistry,
                private messageService: MessageService,
                private analyticsService: AnalyticsService,
                private bucketSearch: BucketSearchService,
                private undo: UndoService,
                private transfers: FileCopyMoveService,
                private deletions: FolderDeletions,
                private page: PageFlush) {
    }

    private readonly messages = inject(AppMessagesService);
    private readonly versioning = inject(BucketVersioningStore);

    delete(event: DeleteObjectEvent): void {
        this.processDeleteObjectEvent(event);
    }

    /** A single file goes without asking; files alone get Undo; anything holding a folder starts at once. */
    private processDeleteObjectEvent(requested: DeleteObjectEvent) {
        const event = this.withoutBusy(requested);
        if (!event) {
            return;
        }
        if (event.forGood) {
            // The connector asks (`deleteForGood`), so no prompt here and nothing to undo.
            if (event.items.some(item => item.isFolder)) {
                this.run(event);
            } else {
                this.sendNow(event);
            }
            return;
        }
        if (event.items.length === 1 && !event.items[0].isFolder) {
            this.stage(event);
            return;
        }
        const trashName = this.trashFor(event);
        const restorable = this.restorable(event.storageDescriptor, event.items);
        this.confirm.ask({ ...event, ...(trashName ? { trashName } : {}), ...(restorable ? { restorable } : {}) }).subscribe(confirmed => {
            // Another delete may have started on one of these while the prompt was open.
            const ready = confirmed ? this.withoutBusy(event) : null;
            if (!ready) {
                return;
            }
            if (ready.items.some(item => item.isFolder)) {
                this.run(ready);
            } else {
                this.stage(ready);
            }
        });
    }

    /** Drops what a running folder delete already covers, and says so; null when nothing is left. */
    private withoutBusy(event: DeleteObjectEvent): DeleteObjectEvent | null {
        const storage = storageRef(event.storageDescriptor);
        const items = event.items.filter(item => !this.deletions.blocking(storage, item.id));
        if (items.length < event.items.length) {
            this.messages.showInfo(this.deletions.refusalFor(storage, event.items.map(item => item.id))!);
        }
        return items.length ? { ...event, items } : null;
    }

    /**
     * Where the trash may refuse some of the files (`Connector.trashTakes`), asks first: what it
     * takes is held for Undo, and what it will not is sent at once, so the connector asks about it
     * there and then. A file is never shown as gone to a trash that did not take it.
     */
    private stage(event: DeleteObjectEvent): void {
        const scope = event.storageDescriptor;
        const connector = this.storage.for(scope);
        if (!connector.trashTakes || !this.trashName(scope)) {
            this.hold(event);
            return;
        }
        connector.trashTakes(scope, event.items.map(item => item.id)).pipe(
            take(1),
            // Not known: nothing is shown as gone before the delete itself has run.
            catchError(() => of(event.items.map(() => false))),
        ).subscribe(takes => {
            const taken = event.items.filter((_, i) => takes[i]);
            const refused = event.items.filter((_, i) => !takes[i]);
            if (taken.length) {
                this.hold({ ...event, items: taken });
            }
            if (refused.length) {
                this.sendNow({ ...event, items: refused });
            }
        });
    }

    /** Files sent with no Undo: their rows leave as each one goes. */
    private sendNow(event: DeleteObjectEvent): void {
        void this.send({ event, staged: false, deleted: 0, emptied: new Set() })
            .then(failures => this.toastFailure(event, failures));
    }

    /**
     * Takes the files off screen and holds the delete back for the undo window. Nothing reaches the
     * server until it ends; a tab closed inside it sends nothing (UndoService), and the next listing
     * shows the files again.
     */
    private hold(event: DeleteObjectEvent): void {
        event.items.forEach(item => this.publishRow(event.storageDescriptor, item, true, true));
        const what = this.what(event);
        const trashName = this.trashFor(event);
        const restorable = trashName ? null : this.restorable(event.storageDescriptor, event.items);
        this.undo.offer({
            message: trashName ? `Moved ${what} to ${trashName}` : `Deleted ${what}`,
            ...(restorable ? { note: restorable } : {}),
            lifeMs: DELETE_DELAY_MS,
            undo: () => event.items.forEach(item => this.publishRow(event.storageDescriptor, item, false, true)),
            commit: () => this.send({ event, staged: true, deleted: 0, emptied: new Set() })
                .then(failures => this.toastFailure(event, failures)),
        });
    }

    /** Sends at once under a progress dialog; the folders stay locked until it ends. */
    private run(event: DeleteObjectEvent): void {
        const scope = event.storageDescriptor;
        const folders = event.items.filter(item => item.isFolder);
        const what = this.what(event);
        const trashName = this.trashFor(event);
        const stoppable = !event.forGood && this.storage.for(scope).capabilities().stopFolderDelete;
        const state = new BehaviorSubject<FolderDeleteState>({
            title: trashName ? `Moving ${what} to ${trashName}` : `Deleting ${what}`,
            rows: [], stoppable, stopping: false,
        });
        const followed: Followed = {
            rows: [], stop: { requested: false },
            changed: () => state.next({ ...state.value, rows: [...followed.rows] }),
        };
        if (stoppable) {
            followed.requestStop = () => {
                followed.stop.requested = true;
                this.transfers.stopping(followed.rows);
                state.next({ ...state.value, stopping: true });
            };
        }
        const sending: Sending = { event, staged: false, deleted: 0, emptied: new Set(), followed };
        let following = true;
        this.confirm.follow({ state$: state, stop: () => followed.requestStop?.() }).subscribe(backgrounded => {
            following = false;
            if (backgrounded) {
                this.transfers.showDeletions();
            } else {
                this.transfers.forgetDeletions(followed.rows);
            }
        });
        // A file still waiting out its Undo may sit in the folder, so it goes first.
        const flushed = this.undo.flush();
        const sent = (flushed !== null ? flushed.then(() => this.send(sending)) : this.send(sending))
            .catch((failure: unknown): DeleteOutcome[] => [{ failure }]);
        void sent.then(failures => {
            const failed = failures.filter(({ failure }) => !(failure instanceof DeleteStoppedError));
            if (!following) {
                if (failed.length) {
                    this.messageService.add({ severity: 'error', summary: this.failureText(event, failed, sending.deleted) });
                }
                return;
            }
            state.next({ ...state.value, outcome: this.outcome(sending, failures, failed, folders.length) });
        });
    }

    private outcome(sending: Sending, failures: DeleteOutcome[], failed: DeleteOutcome[],
                    folders: number): FolderDeleteState['outcome'] {
        const { event } = sending;
        const what = this.what(event);
        const trashName = this.trashFor(event);
        const doing = trashName ? 'moving' : 'deleting';
        const objects = plural(sending.deleted, 'object');
        if (failed.length && failed.every(({ failure }) => failure instanceof DeleteDeclinedError)) {
            return { ok: true, title: this.kept(event, failed.length),
                detail: (failed[0].failure as Error).message };
        }
        if (failed.length && failed.every(({ failure }) => failure instanceof PartialDeleteError && failure.stopped)) {
            const refused = refusedText(failed.map(({ failure }) => failure as PartialDeleteError));
            return { ok: false, title: `Stopped ${doing} ${what}`, detail: `${refused} ${objects} deleted; the rest is still there.` };
        }
        if (failed.length) {
            return { ok: false, title: `Could not ${trashName ? 'move' : 'delete'} ${what}`, detail: this.failureText(event, failed, sending.deleted) };
        }
        if (failures.length) {
            return { ok: true, title: `Stopped ${doing} ${what}`, detail: `${objects} deleted before it stopped. The rest is still there.` };
        }
        return {
            ok: true, title: trashName ? `Moved ${what} to ${trashName}` : `Deleted ${what}`,
            detail: sending.uncounted ? `Everything in ${folders === 1 ? 'it' : 'them'} is gone.` : `${objects} deleted.`,
        };
    }

    /**
     * Sends the delete, one request per item, and resolves once every one has settled -- which is
     * what a write waits on before it lands where something is being deleted (UndoService.flush).
     * Resolves with the failures, empty when everything went.
     */
    private send(sending: Sending): Promise<DeleteOutcome[]> {
        const { event } = sending;
        return lastValueFrom(from(event.items).pipe(
            // mergeMap emits in settle order, not item order, so each outcome carries its item.
            mergeMap(item => this.deleteOne(sending, item).pipe(map(outcome => ({ item, outcome })))),
            toArray(),
            map(settled => {
                this.publishFoldersLeft(sending, settled);
                const outcomes = settled.map(({ outcome }) => outcome);
                if (outcomes.some(outcome => !('failure' in outcome))) {
                    this.analyticsService.trackFileDelete(event.storageDescriptor.connector);
                }
                return outcomes.filter(outcome => 'failure' in outcome);
            }),
        ));
    }

    /** Names the folders that may have emptied: each deleted item's parent; for a failed folder, it and every folder its objects left. */
    private publishFoldersLeft(sending: Sending, settled: { item: ExplorerItem; outcome: DeleteOutcome }[]): void {
        const scope = sending.event.storageDescriptor;
        if (!this.storage.for(scope).capabilities().emptyFoldersVanish) {
            return;
        }
        const folderIds = new Set<string>();
        let folderFailed = false;
        settled.forEach(({ item, outcome }) => {
            if (!('failure' in outcome)) {
                folderIds.add(item.parentId);
            } else if (item.isFolder) {
                folderIds.add(item.id);
                folderFailed = true;
            }
        });
        if (folderFailed) {
            sending.emptied.forEach(id => folderIds.add(id));
        }
        if (folderIds.size > 0) {
            this.foldersLeftSubject.next({ storage: storageRef(scope), folderIds: [...folderIds] });
        }
    }

    // One item's failure must not tear down its siblings' in-flight deletes.
    private deleteOne(sending: Sending, item: ExplorerItem): Observable<DeleteOutcome> {
        const scope = sending.event.storageDescriptor;
        const deletion$ = item.isFolder
            ? this.deleteFolder(sending, item)
            : this.remove(sending.event, item);
        return deletion$.pipe(
            // A folder's row leaves on this, so a delete that completes without a word must still emit.
            defaultIfEmpty(null),
            take(1),
            tap(() => {
                if (!item.isFolder) {
                    sending.deleted++;
                }
                this.publishItemDeletedEvent(scope, item);
            }),
            map(() => ({} as DeleteOutcome)),
            catchError(failure => {
                if (sending.staged) {
                    this.publishRow(scope, item, false);
                }
                return of({ failure });
            }),
        );
    }

    private toastFailure(event: DeleteObjectEvent, all: DeleteOutcome[]): void {
        const declined = all.filter(({ failure }) => failure instanceof DeleteDeclinedError);
        if (declined.length) {
            // Kept as the person chose: said, not reported as a failure.
            this.messageService.add({ severity: 'info', summary: `${this.kept(event, declined.length)}. ${(declined[0].failure as Error).message}` });
        }
        const failures = all.filter(({ failure }) => !(failure instanceof DeleteDeclinedError));
        if (!failures.length) {
            return;
        }
        const reason = this.removalFailureSummary(failures[0].failure);
        const trashName = this.trashFor(event);
        const verb = trashName ? `moved to ${trashName}` : 'deleted';
        this.messageService.add({
            severity: 'error',
            summary: event.items.length === 1 ? reason
                : `${failures.length} of ${event.items.length} items could not be ${verb}. ${reason}`,
        });
    }

    private failureText(event: DeleteObjectEvent, failures: DeleteOutcome[], deleted: number): string {
        const reason = deletionFailureText(failures[0].failure, deleted);
        if (event.items.length === 1) {
            return reason;
        }
        const verb = this.trashFor(event) ? 'moved' : 'deleted';
        return `${failures.length} of ${event.items.length} items could not be ${verb}. ${reason}`;
    }

    /**
     * Brings an item back (`Connector.restore`). Out of a trash (`capabilities().trash`), it leaves
     * the trash, so its row goes as a deleted one would; where it lands is listed afresh on the way.
     * A deleted S3 file (Show deleted) stays where it is and turns into a plain row.
     */
    restore(scope: ConnectionScope, item: ExplorerItem): void {
        const connector = this.storage.for(scope);
        if (!connector.restore) {
            return;
        }
        const fromTrash = connector.capabilities().trash;
        connector.restore(scope, item.id).pipe(defaultIfEmpty(null), take(1)).subscribe({
            next: () => {
                if (fromTrash) {
                    this.publishItemDeletedEvent(scope, item);
                } else {
                    this.publishItemRestored(scope, item);
                }
                this.messageService.add({ severity: 'success', summary: `Restored ${item.name}`, life: 3000 });
            },
            error: error => {
                // Some of the folder's files may be back.
                if (!fromTrash && item.isFolder) { this.publishFolderChanged(scope, item); }
                this.messageService.add({ severity: 'error', summary: summarizeError(error, `Could not restore ${item.name}`) });
            },
        });
    }

    /**
     * That Show deleted can bring a delete here back, as `restorableNote` words it; null where it is
     * for good, or where the caller cannot see the history of every item deleted.
     */
    private restorable(scope: ConnectionScope, items: readonly ExplorerItem[]): string | null {
        // Only a caller who can see deleted files is told they can come back: nobody else is asked.
        if (!historyOffered(scope) || !this.storage.for(scope).capabilities().history) { return null; }
        if (items.some(item => historyAt(scope, item) === 'NONE')) { return null; }
        return restorableNote(scope, this.versioning.peekFacts(scope));
    }

    /** The connector's delete for one item: the one place that chooses which. */
    private remove(event: DeleteObjectEvent, item: ExplorerItem, onPage?: (page: DeletedPage) => void,
                   stop?: StopSignal): Observable<unknown> {
        const scope = event.storageDescriptor;
        const connector = this.storage.for(scope);
        if (event.forGood) {
            // Never `delete` instead: that would hold a file in the trash the person chose to skip.
            return connector.deleteForGood?.(scope, item.id)
                ?? throwError(() => new UnsupportedByConnector('deleteForGood', scope.connector));
        }
        return item.isFolder ? connector.deletePrefix(scope, item.id, onPage, stop) : connector.delete(scope, item.id);
    }

    /** Where this delete moves its items, or null where it is for good. */
    private trashFor(event: DeleteObjectEvent): string | null {
        return event.forGood ? null : this.trashName(event.storageDescriptor);
    }

    /** "the Zoom trash" where the connector's delete moves to a trash (`capabilities().trash`),
     *  else null: a delete for good. */
    private trashName(scope: ConnectionScope): string | null {
        const connector = this.storage.for(scope);
        if (!connector.capabilities().trash) {
            return null;
        }
        return trashNameFor(connector, scope.connector);
    }

    /** "Kept notes.txt", or "Kept 2 items" where only some of a selection was kept. */
    private kept(event: DeleteObjectEvent, count: number): string {
        return `Kept ${count === event.items.length ? this.what(event) : plural(count, 'item')}`;
    }

    private what(event: DeleteObjectEvent): string {
        return event.items.length === 1 ? event.items[0].name : `${event.items.length} items`;
    }

    private deleteFolder(sending: Sending, item: ExplorerItem): Observable<unknown> {
        const scope = sending.event.storageDescriptor;
        const { followed } = sending;
        return defer(() => {
            this.deletions.start(storageRef(scope), item);
            const tracker = this.transfers.trackDeletion(item.name, followed?.requestStop);
            followed?.rows.push(tracker.row);
            followed?.changed();
            let counted = false;
            const onPage = (page: DeletedPage) => {
                counted = true;
                tracker.deleted(page.count);
                sending.deleted += page.count;
                this.publishObjectsGone(scope, page.keys ?? [], sending.emptied);
                followed?.changed();
            };
            // defer: a throw on the call still runs the finalize below, which unlocks the folder.
            return defer(() => this.remove(sending.event, item, onPage, followed?.stop)).pipe(
                tap({
                    next: summary => {
                        // Storage that deletes in one request says how many only here, if at all.
                        const deleted = deletedCount(summary);
                        if (!counted && deleted !== null) {
                            counted = true;
                            sending.deleted += deleted;
                        }
                        tracker.settle({ deleted });
                    },
                    // An error, even a falsy one, is a failure.
                    error: error => tracker.settle({ error }),
                }),
                // Completing without a word, or torn down early, still settles the row; a row that
                // already settled ignores this.
                finalize(() => {
                    sending.uncounted ||= !counted;
                    tracker.settle({ deleted: null });
                    this.deletions.end(storageRef(scope), item);
                    followed?.changed();
                }));
        });
    }

    private publishObjectsGone(scope: ConnectionScope, keys: readonly string[], emptied: Set<string>): void {
        if (!keys.length) {
            return;
        }
        // An upload or copy still waiting to be drawn could otherwise bring a row back.
        this.page.now();
        this.bucketSearch.invalidate(scope.connectionId, scope.rootId);
        const ref = storageRef(scope);
        for (const key of keys) {
            // A folder marker names no row: its folder goes with the delete, or on a re-list.
            if (key.endsWith('/')) {
                continue;
            }
            const parentId = parentOf(key);
            emptied.add(parentId);
            const row = fileEntry(scope, parentId, { key } as S3Object);
            this.changesSubject.next({
                storage: ref, parentId, entryIsFolder: false, entry: { row, gone: true }, deleted: true,
            });
        }
    }

    /** A failure already worded for people (This PC's "Too big for the Recycle Bin") says itself. */
    private removalFailureSummary(err: unknown): string {
        return err instanceof PartialDeleteError || isUserFacing(err) ? (err as Error).message : 'Removal request failed.';
    }

    private publishItemDeletedEvent(storage: ConnectionScope, item: ExplorerItem) {
        this.page.now();
        this.bucketSearch.invalidate(storage.connectionId, storage.rootId);
        const ref = storageRef(storage);
        this.changesSubject.next({
            storage: ref, parentId: item.parentId, entryIsFolder: item.isFolder,
            entry: { row: item, gone: true }, deleted: true,
        });
    }

    /**
     * An undeleted item, back in place: its row loses `deleted`, and a folder's own listing is asked
     * again, since every file in it came back with it.
     */
    private publishItemRestored(scope: ConnectionScope, item: ExplorerItem): void {
        this.page.now();
        this.bucketSearch.invalidate(scope.connectionId, scope.rootId);
        const { deleted: _deleted, ...row } = item;
        this.changesSubject.next({ storage: storageRef(scope), parentId: item.parentId, entryIsFolder: item.isFolder, entry: { row } });
        if (item.isFolder) { this.publishFolderChanged(scope, item); }
    }

    private publishFolderChanged(scope: ConnectionScope, folder: ExplorerItem): void {
        this.page.now();
        this.changesSubject.next({ storage: storageRef(scope), parentId: folder.id, entryIsFolder: false });
    }

    /**
     * The row leaving the views, or coming back (an Undo, or a send that failed): on changes$, where
     * an entry not gone is always one coming back. `staged` while the server is untouched.
     */
    private publishRow(storage: ConnectionScope, item: ExplorerItem, gone: boolean, staged = false): void {
        this.page.now();
        this.changesSubject.next({
            storage: storageRef(storage), parentId: item.parentId, entryIsFolder: item.isFolder,
            entry: gone ? { row: item, gone: true } : { row: item },
            ...(staged ? { staged: true as const } : {}),
        });
    }
}

/** "team/b.txt could not be deleted (AccessDenied), nor 2 other objects." */
function refusedText(failures: readonly PartialDeleteError[]): string {
    const [first, ...rest] = failures.flatMap(failure => failure.errors);
    return `${first.key} could not be deleted (${first.code})${rest.length ? `, nor ${plural(rest.length, 'other object')}` : ''}.`;
}
