import { progressDialogConfig } from '../../common/progress-panel/progress-dialog-config';
import { Injectable, NgZone } from '@angular/core';
import { DialogService, DynamicDialogRef } from "primeng/dynamicdialog";
import { CopyMoveFileDescriptor } from "../../../common/directives/file-drop-area/dropped-files";
import { FileTransferResult } from "./FileTransferResult";
import { catchError, defer, EMPTY, filter, finalize, first, firstValueFrom, map, mergeMap, Observable, of, OperatorFunction, repeat, Subject, Subscription, switchMap, take, takeUntil, tap, throwError } from "rxjs";
import { parentOf } from "../../common/explorer-item";
import { HostGrantDeniedError } from "../../../../service/client-token";
import { ConnectionScope, sameStorage, StorageRef, storageKey, storageRef } from "../../common/connection-scope";
import { absoluteDestinationPrefix, folderObjectDestination } from "./destination-prefix";
import { S3Object } from "../../service/dto/s3-object";
import { ConnectorRegistry } from "../../connectors/connector-registry.service";
import { DEFAULT_CONNECTOR } from "../../connectors/connector-id";
import { FileCopiedMoved } from "./FileCopiedMoved";
import { AnalyticsService } from '../../../../service/analytics.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { LayoutService } from '../../../../layout/service/app.layout.service';
import { refuseIntoItselfElsewhere, refuseTransfer } from '../../common/transfer-guards';
import { BucketSearchService } from '../../search/bucket-search.service';
import { DeletionProgress, TransferFileProgress, TransferProgressData } from './transfer-progress/TransferProgressData';
import { TransferProgressComponent } from './transfer-progress/transfer-progress.component';
import { ExplorerChange, FoldersLeft } from '../../common/explorer-change';
import { fileEntry, folderEntry } from '../../common/explorer-entry';
import { ConfirmationService } from 'primeng/api';
import { ActionOverlayService } from '../action-overlay.service';
import { ExplorerPanesService } from '../../service/explorer-panes.service';
import { outsideZoneToSubscriber } from '../../../../utils/zone';
import { PageFlush } from '../../common/page-flush';
import { relayCopy } from '../../connectors/relay-copy';
import { destinationLabel, WritePreflightService } from '../write-preflight/write-preflight.service';
import { plannedKey, withPlan } from '../write-preflight/write-plan';
import { Connector, QueuedCopy } from '../../connectors/connector';
import { MULTIPART_THRESHOLD_BYTES, RELAY_PART_CONCURRENCY, relayPartSize } from '../../service/multipart-plan';
import { EtagUnreadableError } from '../../service/multipart-errors';
import { countPartBytes } from '../../service/bytes-moved';
import { baseName, mimeOf } from '../../common/file-types';
import { isFetchableLink, SourceLinkRefused } from '../../common/fetchable-link';
import { UndoService } from '../undo/undo.service';
import { ExplorerItem } from '../../common/explorer-item';
import { toRelativeKey } from '../../common/connection-scope';
import { FolderDeletions } from '../delete-object/folder-deletions.service';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';

/** A name may hold a separator — a GitHub branch called `release/2.1` — and then only its
 *  first segment becomes a child of the destination. */
function topSegment(name: string): string {
    return name.split('/')[0];
}

/**
 * The move that undoes `descriptor`: what landed at the destination, under the name it landed
 * with ("Keep both" may have numbered it), back to the folder it left, under its old name.
 */
function reverseMove(descriptor: CopyMoveFileDescriptor, batchId: string): CopyMoveFileDescriptor {
    const item = descriptor.copyMoveItemsHandle.sourceItem;
    const folder = absoluteDestinationPrefix(descriptor.destinationPrefix);
    const name = descriptor.targetName ?? item.name;
    const id = item.isFolder ? `${folder}${name}/` : plannedKey(descriptor.plan, folder + name) ?? folder + name;
    const landedAs = baseName(id);
    const destination = descriptor.destinationStorageDescriptor;
    const landed: ExplorerItem = {
        ...item, id, parentId: folder, name: landedAs, displayPath: toRelativeKey(destination, id),
    };
    return {
        sourceStorageDescriptor: destination,
        // One connection, so one connector, even where a drag payload carried none.
        destinationStorageDescriptor: {
            ...descriptor.sourceStorageDescriptor,
            connector: descriptor.sourceStorageDescriptor.connector ?? destination.connector,
        },
        copyMoveItemsHandle: { sourceItem: landed, action: 'move' },
        destinationPrefix: item.parentId,
        batchId,
        ...(landedAs === item.name ? {} : { targetName: item.name }),
    };
}

/**
 * Whether what `descriptor` moved landed on a name the destination did not already hold. Unknown,
 * where the destination could not be listed, counts as no: an Undo that might take a merged
 * folder's other files with it, or leave a replaced file missing, is not offered.
 */
function landedOnAFreeName(descriptor: CopyMoveFileDescriptor, back: CopyMoveFileDescriptor): boolean {
    const existing = descriptor.plan?.existing;
    return !!existing && !existing.has(back.copyMoveItemsHandle.sourceItem.name);
}

function failureSummary(descriptor: CopyMoveFileDescriptor): string {
    return descriptor.rename ? 'Rename failed' : 'Copy/move failed';
}

// A cross-storage copy streams every byte through the browser.
export const MAX_CONCURRENT_TRANSFERS = 3;

/** The largest object the small-object lane takes. */
export const SMALL_OBJECT_COPY_BYTES = 1024 * 1024;

/** Small objects copied at once, in a lane of their own: they wait on round trips, not bytes. */
export const SMALL_OBJECT_COPY_CONCURRENCY = 6;

function sameConnector(descriptor: CopyMoveFileDescriptor): boolean {
    return (descriptor.sourceStorageDescriptor.connector ?? DEFAULT_CONNECTOR)
        === (descriptor.destinationStorageDescriptor.connector ?? DEFAULT_CONNECTOR);
}

/**
 * Only a copy within one connector: a copy between two is relayed through the browser whole, and a
 * listed size can understate it (GitHub lists an LFS file as its pointer).
 */
function inSmallObjectLane({ descriptor, s3Object }: TransferJob): boolean {
    return sameConnector(descriptor) && Number.isFinite(s3Object.size) && s3Object.size <= SMALL_OBJECT_COPY_BYTES;
}

export interface DeletionTracker {
    row: DeletionProgress;
    deleted: (count: number) => void;
    settle: (outcome: { deleted: number | null } | { error: unknown }) => void;
}

interface TransferJob {
    descriptor: CopyMoveFileDescriptor;
    s3Object: S3Object;
    /** Called once, when the job is over and has queued everything it changes on the page. */
    done: (ok: boolean) => void;
    /** Whether the object was transferred, set as soon as it is known. */
    ok?: boolean;
    /** Set on a retry: releases its count of moves once the job is over, after everything it publishes. */
    ended?: () => void;
}

interface MovingFolder {
    listed: number;
    moved: number;
}

/** Moves still under way out of one storage, and the source folders they have left so far. */
interface Removals {
    storage: StorageRef;
    running: number;
    folderIds: Set<string>;
}

interface LiveListing {
    sub: Subscription | null;
    /** A paste dispatches one of these per item, all under one batch id. */
    batchId: string;
    /** Resolves the copyMove promise this batch owns. */
    abandon: () => void;
    /** Releases what the source's connector prepared for this batch's copies. */
    release: () => void;
    /** Its outcome is known and waits in the page flush. */
    settling: boolean;
}

@Injectable()
export class FileCopyMoveService {

    private readonly resultSubject = new Subject<FileTransferResult>();
    readonly result$: Observable<FileTransferResult> = this.resultSubject.asObservable();
    /** Raised as an item's last object lands, outside the zone: drawn with the rows around it. */
    readonly itemSucceeded$ = new Observable<CopyMoveFileDescriptor>(subscriber =>
        this.transferProgress.itemSucceeded$.subscribe(descriptor => this.page.later(() => subscriber.next(descriptor))));

    private readonly changesSubject = new Subject<ExplorerChange>();
    readonly changes$: Observable<ExplorerChange> = this.changesSubject.asObservable();

    private readonly foldersLeftSubject = new Subject<FoldersLeft>();
    readonly foldersLeft$: Observable<FoldersLeft> = this.foldersLeftSubject.asObservable();

    /**
     * One queue for every dispatch. A bound inside a single copyMove() would not bind
     * a multi-item paste, which calls copyMove once per clipboard item.
     */
    private readonly transfers = new Subject<TransferJob>();

    private readonly cancelAll$ = new Subject<void>();
    private readonly liveListings = new Set<LiveListing>();
    private readonly declinedHostGrantByBatch = new Map<string, HostGrantDeniedError>();
    /**
     * Folders whose objects are still being transferred: how many were listed and how many have
     * moved out. A moved folder's source side is published once, when its last object settles,
     * since the folder row cannot change before then; a change per object made every view of the
     * source re-list for the whole move.
     */
    private readonly foldersInFlight = new Map<CopyMoveFileDescriptor, MovingFolder>();
    /**
     * The folders the objects of a moved folder have left, up to the moved folder itself, where the
     * connector has to remove them (`Connector.removeEmptiedFolders`).
     */
    private readonly foldersToRemove = new Map<CopyMoveFileDescriptor, Set<string>>();
    /** Removals of emptied folders under way. A Stop publishes the source side only after them. */
    private readonly removingFolders = new Set<Promise<unknown>>();
    /**
     * Moves out of each storage, by `storageKey`. A copyMove counts until its promise settles, a
     * retried object until its job ends. When a storage's count reaches 0, the folders its moves
     * left are published as one `FoldersLeft`.
     */
    private readonly removals = new Map<string, Removals>();
    /** copyMoveChecked calls of the current tick, by source and destination folder. */
    private readonly gathering = new Map<string, { descriptors: CopyMoveFileDescriptor[]; outcome: Promise<boolean[] | null> }>();

    private progressDialogReference: DynamicDialogRef | null = null;
    /** Jobs the queue is running. When it reaches 0 what they changed on the page is drawn at once. */
    private running = 0;

    constructor(
        private storage: ConnectorRegistry,
        private analyticsService: AnalyticsService,
        private appMessagesService: AppMessagesService,
        private bucketSearch: BucketSearchService,
        private transferProgress: TransferProgressData,
        private dialogService: DialogService,
        private layoutService: LayoutService,
        private confirmationService: ConfirmationService,
        private overlay: ActionOverlayService,
        private panes: ExplorerPanesService,
        private zone: NgZone,
        private preflight: WritePreflightService,
        private undo: UndoService,
        private deletions: FolderDeletions,
        private page: PageFlush,
        private connections: DynamicS3ConnectionService,
    ) {
        const lane = (jobs: Observable<TransferJob>, concurrency: number) => jobs.pipe(
            mergeMap(job => this.runTransferSafely(job), concurrency),
            // Cancelling completes the chain, unsubscribing every in-flight transfer and
            // running its teardown; repeat() re-arms for the next one.
            takeUntil(this.cancelAll$),
            repeat(),
        ).subscribe();
        lane(this.transfers.pipe(filter(job => !inSmallObjectLane(job))), MAX_CONCURRENT_TRANSFERS);
        lane(this.transfers.pipe(filter(job => inSmallObjectLane(job))), SMALL_OBJECT_COPY_CONCURRENCY);

        this.transferProgress.retryRequests$.subscribe(
            rows => rows.forEach(row => this.retry(row)));
    }

    copyMove(copyMoveFileDescriptor: CopyMoveFileDescriptor): Promise<boolean> {
        const refusal = this.deletionInTheWay(copyMoveFileDescriptor);
        if (refusal) {
            this.appMessagesService.showInfo(refusal);
            return Promise.resolve(false);
        }
        const descriptor = this.withSourceConnector(this.clampCrossConnectionMove(copyMoveFileDescriptor));
        // Taken before the destination is resolved, which a connector may answer a turn later:
        // a paste or drop calls this for all its items in one tick, so they end as one.
        const removalEnded = this.removalStarted(descriptor);
        return new Promise<boolean>(resolve => {
            // of(...) on S3, so this runs in the same tick and no caller acquires a
            // microtask boundary it did not have.
            // first(): a chain that completes without emitting would otherwise leave
            // this promise unsettled, and the clipboard hold with it.
            this.refusalOf(descriptor).pipe(first()).subscribe({
                // RxJS rethrows a synchronous throw from next out of band, so without
                // this the promise never settles and the clipboard hold never clears.
                next: refusal => {
                    try {
                        this.startTransfer(descriptor, refusal, resolve);
                    } catch (err) {
                        this.appMessagesService.showError(err, failureSummary(descriptor));
                        resolve(false);
                    }
                },
                error: err => {
                    this.appMessagesService.showError(err, failureSummary(descriptor));
                    resolve(false);
                },
            });
        }).finally(removalEnded);
    }

    /**
     * copyMove for every descriptor, after asking once about the names the destination already
     * holds. A drop and an import come through here; a paste asks for its batch itself,
     * since it has already worked out which items it refuses.
     *
     * A drag of several items arrives as one call per item, all in the same tick, so calls made
     * together into the same folder are gathered into one batch: one question, and one plan, so
     * two kept copies cannot be given the same new name.
     *
     * Resolves one outcome per descriptor, or null when the user cancelled at the prompt, in which
     * case nothing was written. A move that went through offers Undo, unless `offerUndo` is false,
     * as it is for the move that undoes one.
     */
    copyMoveChecked(descriptors: readonly CopyMoveFileDescriptor[], offerUndo = true): Promise<boolean[] | null> {
        if (descriptors.length === 0) {
            return Promise.resolve([]);
        }
        const { sourceStorageDescriptor: from, destinationStorageDescriptor: to, destinationPrefix } = descriptors[0];
        const key = JSON.stringify([from.connectionId, from.rootId, to.connectionId, to.rootId, destinationPrefix, offerUndo]);
        let gathered = this.gathering.get(key);
        if (!gathered) {
            const batch: CopyMoveFileDescriptor[] = [];
            gathered = {
                descriptors: batch,
                outcome: Promise.resolve().then(() => {
                    this.gathering.delete(key);
                    return this.checkThenCopy(batch, offerUndo);
                }),
            };
            this.gathering.set(key, gathered);
        }
        const offset = gathered.descriptors.length;
        gathered.descriptors.push(...descriptors);
        return gathered.outcome.then(outcomes => outcomes && outcomes.slice(offset, offset + descriptors.length));
    }

    /** Why a folder delete stops this moving something out of it, or writing into it. */
    private deletionInTheWay(descriptor: CopyMoveFileDescriptor): string | null {
        const item = descriptor.copyMoveItemsHandle.sourceItem;
        const landing = absoluteDestinationPrefix(descriptor.destinationPrefix) + (descriptor.targetName ?? item.name)
            + (item.isFolder ? '/' : '');
        return this.deletions.refusalFor(storageRef(descriptor.sourceStorageDescriptor), [item.id])
            ?? this.deletions.refusalInto(storageRef(descriptor.destinationStorageDescriptor), landing);
    }

    private async checkThenCopy(descriptors: readonly CopyMoveFileDescriptor[], offerUndo: boolean): Promise<boolean[] | null> {
        // A delete still waiting out its Undo goes first: this may write where it is.
        await this.undo.flush();
        const refusal = descriptors.map(descriptor => this.deletionInTheWay(descriptor)).find(reason => !!reason);
        if (refusal) {
            this.appMessagesService.showInfo(refusal);
            return null;
        }
        // One connection per batch (the gathering key), so one look-up names the connector for all.
        const connector = (await this.savedSourceConnector(descriptors[0])).sourceStorageDescriptor.connector;
        const resolved = connector
            ? descriptors.map(descriptor => ({
                ...descriptor,
                sourceStorageDescriptor: { ...descriptor.sourceStorageDescriptor, connector: descriptor.sourceStorageDescriptor.connector ?? connector },
            }))
            : descriptors;
        const first = resolved[0];
        const source = first.sourceStorageDescriptor;
        const destination = first.destinationStorageDescriptor;
        const inSameStorage = sameStorage(source, destination);
        // An item copyMove will refuse ("already in this folder") must not raise a prompt first.
        // A chain that cannot be resolved refuses nothing here: copyMove resolves it again, and
        // an item that gets past it there must not get past unchecked.
        const chain = await firstValueFrom(this.destinationChain(first, inSameStorage), { defaultValue: [] })
            .catch(() => null);
        const items = resolved.map(descriptor => descriptor.copyMoveItemsHandle.sourceItem);
        const elsewhere = await Promise.all(items.map(item => firstValueFrom(this.intoItselfElsewhere(first, item))));
        const plannable = items.filter((item, i) => elsewhere[i] === null
            && (chain === null || refuseTransfer(item, chain, inSameStorage) === null));
        const plan = plannable.length
            ? await firstValueFrom(this.preflight.planTransfer(source, destination, first.destinationPrefix, plannable))
            : undefined;
        if (plan === null) {
            return null;
        }
        const dispatched = resolved.map(descriptor => withPlan(descriptor, plan));
        const outcomes = await Promise.all(dispatched.map(descriptor => this.copyMove(descriptor)));
        if (offerUndo) {
            this.offerMoveUndo(dispatched, outcomes);
        }
        return outcomes;
    }

    /**
     * Offers to put back what a move took away: a move is a copy and a delete, so its undo is the
     * same pair the other way -- copy back, then delete -- through the same queue and panel, and
     * through the same check, in case the old name was taken in the meantime. Only the items that
     * moved whole are offered; a copy, which deleted nothing, is not.
     */
    offerMoveUndo(descriptors: readonly CopyMoveFileDescriptor[], outcomes: readonly boolean[]): void {
        const batchId = crypto.randomUUID();
        const pairs = descriptors
            .filter((descriptor, i) => outcomes[i]
                && descriptor.copyMoveItemsHandle.action === 'move' && !descriptor.rename
                // A move into another connection ran as a copy (clampCrossConnectionMove).
                && descriptor.sourceStorageDescriptor.connectionId === descriptor.destinationStorageDescriptor.connectionId)
            .map(descriptor => ({ descriptor, back: reverseMove(descriptor, batchId) }))
            .filter(({ descriptor, back }) => landedOnAFreeName(descriptor, back));
        if (pairs.length === 0) {
            return;
        }
        const moved = pairs.map(pair => pair.descriptor);
        const back = pairs.map(pair => pair.back);
        const [first] = moved;
        const folder = destinationLabel(first.destinationStorageDescriptor, absoluteDestinationPrefix(first.destinationPrefix));
        this.undo.offer({
            message: moved.length === 1
                ? `Moved ${first.copyMoveItemsHandle.sourceItem.name} to ${folder}`
                : `Moved ${moved.length} items to ${folder}`,
            undo: () => {
                // Each original folder is a batch of its own: one check per place written into.
                const byFolder = new Map<string, CopyMoveFileDescriptor[]>();
                back.forEach(descriptor => byFolder.set(descriptor.destinationPrefix,
                    [...byFolder.get(descriptor.destinationPrefix) ?? [], descriptor]));
                void Promise.all([...byFolder.values()].map(group => this.copyMoveChecked(group, false)))
                    .finally(() => this.storage.for(back[0].sourceStorageDescriptor).releaseBatch(batchId));
            },
        });
    }

    /**
     * This service issues the delete, so it decides here rather than trusting its callers:
     * a move out of another connection deletes from storage the destination cannot vouch for.
     */
    private clampCrossConnectionMove(descriptor: CopyMoveFileDescriptor): CopyMoveFileDescriptor {
        const handle = descriptor.copyMoveItemsHandle;
        const action = descriptor.sourceStorageDescriptor.connectionId
            !== descriptor.destinationStorageDescriptor.connectionId ? 'copy' : handle.action;
        if (action === handle.action) {
            return descriptor;
        }
        return { ...descriptor, copyMoveItemsHandle: { ...handle, action } };
    }

    /**
     * A drag payload is untrusted, so its connector is dropped; the open pane it came
     * from still holds one. A connector already on the descriptor is left alone.
     */
    private withSourceConnector(descriptor: CopyMoveFileDescriptor): CopyMoveFileDescriptor {
        const source = descriptor.sourceStorageDescriptor;
        if (source.connector) {
            return descriptor;
        }
        const connector = this.panes.panes.find(
            pane => pane.storageDescriptor?.connectionId === source.connectionId
                && pane.storageDescriptor?.connector)?.storageDescriptor?.connector;
        if (!connector) {
            return descriptor;
        }
        return { ...descriptor, sourceStorageDescriptor: { ...source, connector } };
    }

    /**
     * `withSourceConnector`, and where no pane here shows the source (a drop from another tab or
     * window, whose panes are its own), the connector of the connection as this device saved it:
     * the drag is never asked. A connection not saved here is an account's, which is S3.
     */
    private async savedSourceConnector(descriptor: CopyMoveFileDescriptor): Promise<CopyMoveFileDescriptor> {
        const fromPane = this.withSourceConnector(descriptor);
        const source = fromPane.sourceStorageDescriptor;
        if (source.connector) {
            return fromPane;
        }
        const saved = await firstValueFrom(this.connections.getDeviceConnection(source.connectionId), { defaultValue: undefined })
            .catch((): undefined => undefined);
        return saved?.connector
            ? { ...fromPane, sourceStorageDescriptor: { ...source, connector: saved.connector } }
            : fromPane;
    }

    private destinationChain(
        copyMoveFileDescriptor: CopyMoveFileDescriptor,
        inSameStorage: boolean,
    ): Observable<string[]> {
        if (!inSameStorage) {
            return of([]);
        }
        const sd = copyMoveFileDescriptor.destinationStorageDescriptor;
        return this.storage.for(sd)
            .ancestors(sd, absoluteDestinationPrefix(copyMoveFileDescriptor.destinationPrefix))
            .pipe(map(chain => chain.map(i => i.id)));
    }

    private refusalOf(descriptor: CopyMoveFileDescriptor): Observable<string | null> {
        const item = descriptor.copyMoveItemsHandle.sourceItem;
        return sameStorage(descriptor.sourceStorageDescriptor, descriptor.destinationStorageDescriptor)
            ? this.destinationChain(descriptor, true).pipe(
                map(chain => refuseTransfer(item, chain, true, descriptor.targetName)))
            : this.intoItselfElsewhere(descriptor, item);
    }

    private intoItselfElsewhere(descriptor: CopyMoveFileDescriptor, item: ExplorerItem): Observable<string | null> {
        return refuseIntoItselfElsewhere(this.storage, descriptor.sourceStorageDescriptor,
            descriptor.destinationStorageDescriptor, item, absoluteDestinationPrefix(descriptor.destinationPrefix));
    }

    private startTransfer(
        copyMoveFileDescriptor: CopyMoveFileDescriptor,
        refusal: string | null,
        resolve: (ok: boolean) => void,
    ): void {
        const item = copyMoveFileDescriptor.copyMoveItemsHandle.sourceItem;
        if (refusal !== null) {
            const handle = copyMoveFileDescriptor.copyMoveItemsHandle;
            const verb = copyMoveFileDescriptor.rename ? 'rename' : handle.action === 'copy' ? 'copy' : 'move';
            this.appMessagesService.showWarn(`Cannot ${verb} here — ${refusal}.`);
            resolve(false);
            return;
        }

        this.transferProgress.addItem(copyMoveFileDescriptor);
        this.showProgress();
        // The batch settles once its listing has ended and every job it queued has reported.
        let pending = 0;
        let jobsOk = true;
        let listed: boolean | null = null;

        const entry: LiveListing = {
            sub: null, batchId: copyMoveFileDescriptor.batchId, abandon: () => resolve(false), settling: false,
            release: () => this.storage.for(copyMoveFileDescriptor.sourceStorageDescriptor)
                .releaseBatch(copyMoveFileDescriptor.batchId),
        };
        this.liveListings.add(entry);

        // Released when the batch settles, never when the listing completes. A folder's
        // listing drains its pages long before its copies finish, so releasing on complete
        // would empty the registry mid-batch and leave a later cancel nothing to abandon.
        if (item.isFolder) {
            this.foldersInFlight.set(copyMoveFileDescriptor, { listed: 0, moved: 0 });
        }
        const finish = () => {
            this.liveListings.delete(entry);
            // The refusal belongs to the paste, not to the item that met it first. Released before
            // the source is published: This PC removes the folders a move emptied on release, and
            // the re-list the publish brings waits for that.
            if (![...this.liveListings].some(live => live.batchId === entry.batchId)) {
                this.declinedHostGrantByBatch.delete(entry.batchId);
                entry.release();
            }
            // Taken now: a Stop from here on has nothing left of this folder to settle.
            const moving = this.foldersInFlight.get(copyMoveFileDescriptor);
            this.foldersInFlight.delete(copyMoveFileDescriptor);
            const settled = (removed: boolean) => {
                this.folderSettled(copyMoveFileDescriptor, moving, !!listed && removed);
                resolve(!!listed && jobsOk);
            };
            const removing = this.removeEmptiedFolders(copyMoveFileDescriptor);
            if (removing === null) {
                settled(true);
            } else {
                this.drawAfter(removing, settled);
            }
        };
        // Drawn after the objects' own changes, which are already queued. A paste waits on all its
        // items (Undo, the toast), so the last of them draws them at once, in one pass.
        const settleIfDone = () => {
            if (entry.settling || listed === null || pending > 0) {
                return;
            }
            entry.settling = true;
            this.page.later(finish);
            if (this.running === 0
                || ![...this.liveListings].some(live => live.batchId === entry.batchId && !live.settling)) {
                this.page.now();
            }
        };
        const settle = (listingOk: boolean) => {
            listed = listingOk;
            settleIfDone();
        };
        const onReported = (ok: boolean) => {
            pending--;
            jobsOk &&= ok;
            settleIfDone();
        };

        // defer: a listing that throws as it starts fails like one that errors, and settles.
        entry.sub = defer(() => this.createCopyMoveObservable(copyMoveFileDescriptor)).subscribe({
            next: s3Object => {
                // A loose file emits one value here too -- don't report a listing it never had.
                if (item.isFolder) {
                    this.transferProgress.objectListed(copyMoveFileDescriptor, s3Object.key, s3Object.size);
                    const inFlight = this.foldersInFlight.get(copyMoveFileDescriptor);
                    if (inFlight) { inFlight.listed++; }
                }
                pending++;
                this.queue({ descriptor: copyMoveFileDescriptor, s3Object, done: onReported });
            },
            error: err => {
                this.appMessagesService.showError(err, failureSummary(copyMoveFileDescriptor));
                if (item.isFolder) {
                    this.transferProgress.listingFailed(copyMoveFileDescriptor.batchId, item.id, err);
                }
                settle(false);
            },
            complete: () => {
                if (item.isFolder) {
                    this.transferProgress.listingDone(copyMoveFileDescriptor.batchId, item.id);
                }
                settle(true);
            },
        });
    }

    /** A folder delete's panel row; the panel opens for it only on `showDeletions`. */
    trackDeletion(name: string, stop?: () => void): DeletionTracker {
        const row = this.transferProgress.deletionStarted(name);
        row.stop = stop;
        return {
            row,
            deleted: count => this.transferProgress.deletionProgressed(row, count),
            settle: outcome => this.transferProgress.deletionSettled(row, outcome),
        };
    }

    showDeletions(): void {
        this.showProgress();
    }

    forgetDeletions(rows: readonly DeletionProgress[]): void {
        this.transferProgress.deletionsForgotten(rows);
    }

    stopping(rows: readonly DeletionProgress[]): void {
        this.transferProgress.deletionsStopping(rows);
    }

    /**
     * Stop everything: the queue, every draining listing, and the model. Each unfinished batch is
     * resolved directly: jobs still buffered in a lane never report.
     *
     * Do NOT stop the listings with takeUntil: that completes them, firing listingDone and
     * marking the batch fully listed.
     */
    cancelTransfers(): void {
        this.cancelAll$.next();
        // What already landed is shown, and a batch that finished is settled as done, before
        // the rest is stopped: abandoning it would report a completed move as failed.
        this.page.now();
        const batches = [...this.liveListings];
        this.liveListings.clear();
        batches.forEach(batch => {
            batch.sub?.unsubscribe();
            batch.abandon();
            batch.release();
        });
        this.declinedHostGrantByBatch.clear();
        // Queued jobs never settle, so a stopped move is published here: what left before the
        // stop may have emptied a folder.
        const folders = [...this.foldersInFlight];
        this.foldersInFlight.clear();
        const removals = [...this.removals.values()];
        this.removals.clear();
        const publish = () => {
            folders.forEach(([descriptor, moving]) => this.folderSettled(descriptor, moving, false));
            removals.forEach(removal => this.publishFoldersLeft(removal));
        };
        [...this.foldersToRemove.keys()].forEach(descriptor => { void this.removeEmptiedFolders(descriptor); });
        if (this.removingFolders.size > 0) {
            this.drawAfter(Promise.all(this.removingFolders), publish);
        } else {
            publish();
        }
        this.transferProgress.clearTransfers();
    }

    /**
     * Dismiss the panel, prompting first if transfers are still running.
     *
     * No re-entrancy guard, matching the upload panel: once the prompt is up its z-index
     * makes the panel non-topmost and its mask covers the close button, so a latch would
     * only add a way to get stuck.
     */
    requestClose(): void {
        if (!this.transferProgress.hasPendingTransfers()) {
            if (this.transferProgress.hasStoppableDeletions()) {
                this.askToStopDeleting();
            } else {
                this.progressDialogReference?.close();
            }
            return;
        }
        this.overlay.markOpen();
        const words = this.transferProgress.words();
        this.confirmationService.confirm({
            header: `${words.stop}?`,
            message: `${words.doing} is still in progress. Stopping cancels the remaining objects. `
                + `Objects already ${words.did.toLowerCase()} stay in place.`,
            icon: 'pi pi-exclamation-triangle',
            acceptLabel: words.stop,
            rejectLabel: `Keep ${words.doing.toLowerCase()}`,
            acceptIcon: 'none',
            rejectIcon: 'none',
            rejectButtonStyleClass: 'p-button-text',
            defaultFocus: 'reject',
            accept: () => {
                this.overlay.markClosed();
                this.stopAndClose();
            },
            reject: () => {
                this.overlay.markClosed();
            },
        });
    }

    private askToStopDeleting(): void {
        this.overlay.markOpen();
        this.confirmationService.confirm({
            header: 'Stop deleting?',
            message: 'What has not been deleted yet stays. What is already deleted cannot be brought back.',
            icon: 'pi pi-exclamation-triangle',
            acceptLabel: 'Stop deleting',
            rejectLabel: 'Keep deleting',
            acceptIcon: 'none',
            rejectIcon: 'none',
            rejectButtonStyleClass: 'p-button-text',
            defaultFocus: 'reject',
            accept: () => {
                this.overlay.markClosed();
                this.transferProgress.stopDeletions();
            },
            reject: () => {
                this.overlay.markClosed();
            },
        });
    }

    private stopAndClose(): void {
        // The queue keeps running while the prompt is open, so it may already have drained.
        const stoppedSomething = this.transferProgress.hasPendingTransfers();
        // Read the counts before cancelling: cancelTransfers() clears the model.
        const { completed, total, skipped } = this.transferProgress.overallProgress();
        const soFar = this.transferProgress.hasIncompleteListing() ? ' so far' : '';
        const verb = this.transferProgress.words().did.toLowerCase();
        this.cancelTransfers();
        // A running folder delete keeps the panel open.
        if (!this.transferProgress.deletions.length) {
            this.progressDialogReference?.close();
        }
        const skippedNote = skipped ? `, ${skipped} skipped` : '';
        this.appMessagesService.showInfo(stoppedSomething
            ? `Transfer stopped — ${completed} of ${total} objects ${verb}${soFar}${skippedNote}`
            : `Transfer finished — ${completed} of ${total} objects ${verb}${skippedNote}`);
    }

    /**
     * Tells the connector a page of objects is queued between two of its connections, before the
     * first of them starts, so it may sign their links ahead in batches. Never throws: a key is
     * worked out again at dequeue, which is where a bad one fails its own job.
     */
    private announceCopies(descriptor: CopyMoveFileDescriptor, objects: readonly S3Object[]): void {
        const source = descriptor.sourceStorageDescriptor;
        const connector = this.storage.for(source);
        if (!connector.copiesQueued || !sameConnector(descriptor)) {
            return;
        }
        const copies: QueuedCopy[] = [];
        for (const object of objects) {
            try {
                const key = plannedKey(descriptor.plan, this.createDestinationKey(descriptor, object));
                if (key !== null) {
                    copies.push({ sourceKey: object.key, key });
                }
            } catch {
                // The same key fails this object's own job at dequeue.
            }
        }
        if (copies.length > 0) {
            connector.copiesQueued(source, descriptor.destinationStorageDescriptor, descriptor.batchId, copies);
        }
    }


    /** The queue runs outside the Angular zone, so a finished object is no pass of the page. */
    private queue(job: TransferJob): void {
        this.zone.runOutsideAngular(() => this.transfers.next(job));
    }

    // The original copyMove() promise already settled and the clipboard hold already
    // acted on it, so a retried job must not reach back into it.
    private retry(row: TransferFileProgress): void {
        // Retrying is someone saying they are ready to be asked again, and a retried job
        // brings no listing with it, so nothing else would ever drop the refusal.
        this.declinedHostGrantByBatch.delete(row.descriptor.batchId);
        const removalEnded = this.removalStarted(row.descriptor);
        const ended = () => {
            const removing = this.removeEmptiedFolders(row.descriptor);
            if (removing === null) {
                removalEnded();
                return;
            }
            this.drawAfter(removing, removed => {
                // The object's own change listed the source while its folder still stood.
                if (removed) {
                    this.publishSourceChange(row.descriptor, false);
                }
                removalEnded();
            });
        };
        this.queue({ descriptor: row.descriptor, s3Object: row.s3Object, done: () => {}, ended });
    }

    private runTransferSafely(job: TransferJob) {
        // defer: createDestinationKey can throw, and a throw in the mergeMap projection
        // tears down the queue every other transfer is waiting in.
        return defer(() => {
            this.running++;
            // Dequeue-time, not enqueue: up to a lane's concurrency jobs earlier.
            this.transferProgress.objectStarted(job.descriptor, job.s3Object.key, job.s3Object);
            const declined = this.declinedHostGrantByBatch.get(job.descriptor.batchId);
            return declined ? throwError(() => declined) : this.runTransfer(job);
        }).pipe(
            catchError(err => {
                if (err instanceof HostGrantDeniedError) {
                    this.declinedHostGrantByBatch.set(job.descriptor.batchId, err);
                }
                const shown = this.transferProgress.objectFailed(
                    job.descriptor, job.s3Object.key, err);
                // The panel is the surface for a failed object -- unless it is absent, or
                // has been reset out from under a batch that is still running.
                if (!shown || !this.progressDialogReference) {
                    this.page.later(() => this.appMessagesService.showError(err, failureSummary(job.descriptor)));
                }
                return EMPTY;
            }),
            // Every way a job ends. Reported last, so what settles its batch is drawn after it.
            finalize(() => {
                if (job.ended) {
                    this.page.later(job.ended);
                }
                const idle = --this.running === 0;
                job.done(job.ok ?? false);
                if (idle) {
                    this.page.now();
                }
            }),
        );
    }

    /**
     * One connector owns both ends: it moves the bytes itself, server-side where it can.
     * Two different connectors: neither can reach the other, so the bytes come through
     * the browser.
     */
    private transferBytes(descriptor: CopyMoveFileDescriptor, s3Object: S3Object,
                          destinationKey: string): Observable<FileCopiedMoved> {
        const source = descriptor.sourceStorageDescriptor;
        const destination = descriptor.destinationStorageDescriptor;
        const moved = descriptor.copyMoveItemsHandle.action === 'move';
        return sameConnector(descriptor)
            ? this.storage.for(source).copy(
                source, s3Object, destination.rootId, destinationKey, moved, destination,
                loaded => this.transferProgress.objectProgress(descriptor, s3Object.key, loaded))
            : this.relay(descriptor, s3Object, destinationKey);
    }

    /**
     * In parts where the source reads a span and the destination writes in parts (This PC to S3,
     * `relayInParts`), for a file larger than one request. Otherwise whole (`relayWhole`).
     */
    private relay(descriptor: CopyMoveFileDescriptor, s3Object: S3Object,
                  destinationKey: string): Observable<FileCopiedMoved> {
        const reader = this.storage.for(descriptor.sourceStorageDescriptor);
        const writer = this.storage.for(descriptor.destinationStorageDescriptor);
        if (writer.saveFromUrl && reader.streamingUrl) {
            return this.relayByLink(descriptor, s3Object, destinationKey, reader, writer);
        }
        // At or below one request, the destination would send the file in one PUT all the same,
        // and a whole read shows its progress as it reads. A folder's `<name>/` entry is empty.
        return reader.readRange && writer.uploadParts && s3Object.size > MULTIPART_THRESHOLD_BYTES
            ? this.relayInParts(descriptor, s3Object, destinationKey, reader, writer)
            : this.relayWhole(descriptor, s3Object, destinationKey, reader, writer);
    }

    /**
     * The destination fetches the source's own link (S3 to This PC: the disk process fetches it), so
     * no byte passes the page and nothing but the signed link leaves it. A source with no plain
     * link for the object (inside an archive) is read whole, as any other relay.
     */
    private relayByLink(descriptor: CopyMoveFileDescriptor, s3Object: S3Object, destinationKey: string,
                        reader: Connector, writer: Connector): Observable<FileCopiedMoved> {
        const source = descriptor.sourceStorageDescriptor;
        const destination = descriptor.destinationStorageDescriptor;
        const report = (written: number) => this.transferProgress.objectProgress(descriptor, s3Object.key, written);
        // A folder's `<name>/` entry needs no link: the destination makes the folder.
        const folder = s3Object.key.endsWith('/');
        const link$ = folder ? of('') : reader.streamingUrl!(source, s3Object.key);
        return defer(() => {
            report(0);
            return link$;
        }).pipe(
            switchMap(url => !folder && !isFetchableLink(url)
                ? this.relayWhole(descriptor, s3Object, destinationKey, reader, writer)
                : writer.saveFromUrl!(destination, destinationKey, url ?? '', report).pipe(
                    outsideZoneToSubscriber(this.zone),
                    this.relayed(s3Object, destination, destinationKey),
                    // A link that works only from the page (a server's, with its cookie): read here.
                    catchError(error => error instanceof SourceLinkRefused
                        ? this.relayWhole(descriptor, s3Object, destinationKey, reader, writer)
                        : throwError(() => error)))),
        );
    }

    /**
     * Buffers the object rather than streaming it: Connector.upload takes a browser File, and
     * HttpClient cannot send a ReadableStream at all. Memory is not bounded by a part size the way a
     * same-connector relay bounds it, and the disk that would otherwise absorb a large Blob is
     * unavailable on a machine low on free space.
     */
    private relayWhole(descriptor: CopyMoveFileDescriptor, s3Object: S3Object, destinationKey: string,
                       reader: Connector, writer: Connector): Observable<FileCopiedMoved> {
        const source = descriptor.sourceStorageDescriptor;
        const destination = descriptor.destinationStorageDescriptor;
        return relayCopy({
            from: reader, source, object: s3Object,
            to: writer, destination, destinationKey, batchId: descriptor.batchId,
            // objectProgress keeps its own redraws to a few a second.
        }, this.zone, loaded => this.transferProgress.objectProgress(descriptor, s3Object.key, loaded));
    }

    /**
     * A relay in parts, between a source that reads a span (`readRange`, This PC) and a destination
     * that writes in parts (`uploadParts`, S3): the destination asks for each part as its upload
     * reaches it, and the source reads just that span, so an object holds at most
     * RELAY_PART_CONCURRENCY parts of RELAY_PART_BYTES in this page, whatever its size. Neither end
     * sees the other: the source answers spans, the destination calls a body. Stop unsubscribes the
     * upload, which stops the reads in flight and asks for no more.
     *
     * Planned on the file's size as the copy starts, not as it was listed, which the source then
     * confirms with every part: a file that grows or shrinks during the copy fails
     * (`SourceChangedError`) rather than landing as two revisions. A bucket that hides the ETag a
     * part needs is written whole, as an upload to it is.
     *
     * Wrapped once, here: both ends run in the zone they are asked from, the queue asks from
     * outside, and the outcome goes back to it there.
     */
    private relayInParts(descriptor: CopyMoveFileDescriptor, s3Object: S3Object, destinationKey: string,
                         reader: Connector, writer: Connector): Observable<FileCopiedMoved> {
        const source = descriptor.sourceStorageDescriptor;
        // Each part is read and then written, and a part counts once it has landed.
        const report = (written: number) => this.transferProgress.objectProgress(descriptor, s3Object.key, written);
        return defer(() => {
            report(0);
            return reader.item?.(source, s3Object.key) ?? of(undefined);
        }).pipe(
            map(item => item?.size ?? s3Object.size),
            // Shrunk to one request since it was listed: an empty file has no span to read.
            switchMap(size => size <= MULTIPART_THRESHOLD_BYTES
                ? this.relayWhole(descriptor, s3Object, destinationKey, reader, writer)
                : this.writeParts(descriptor, s3Object, destinationKey, reader, writer, size, report)),
        );
    }

    private writeParts(descriptor: CopyMoveFileDescriptor, s3Object: S3Object, destinationKey: string,
                       reader: Connector, writer: Connector, size: number,
                       report: (written: number) => void): Observable<FileCopiedMoved> {
        const source = descriptor.sourceStorageDescriptor;
        const destination = descriptor.destinationStorageDescriptor;
        return writer.uploadParts!(destination, {
                key: destinationKey,
                size,
                partSize: relayPartSize(size),
                concurrency: RELAY_PART_CONCURRENCY,
                attributes: { contentType: mimeOf(undefined, destinationKey) },
                body: range => reader.readRange!(source, s3Object.key, range, size),
                onProgress: countPartBytes(report),
            }).pipe(
            map(() => size),
            outsideZoneToSubscriber(this.zone),
            this.relayed(s3Object, destination, destinationKey),
            catchError(error => error instanceof EtagUnreadableError
                ? this.relayWhole(descriptor, s3Object, destinationKey, reader, writer)
                : throwError(() => error)),
        );
    }

    /** A relayed object's result, from the size written. */
    private relayed(s3Object: S3Object, destination: ConnectionScope,
                    destinationKey: string): OperatorFunction<number, FileCopiedMoved> {
        return source => source.pipe(
            map(size => ({
                sourceObject: s3Object,
                destinationObject: {
                    bucket: destination.rootId,
                    key: destinationKey,
                    size,
                    lastModified: new Date().toISOString(),
                },
                moved: false,
            })),
            // One relayed object is one result. The queue runs a bounded number at a
            // time, and a job that never completes holds its place forever.
            take(1),
        );
    }

    private runTransfer(job: TransferJob) {
        const { descriptor, s3Object } = job;
        const source = storageRef(descriptor.sourceStorageDescriptor);
        const destination = storageRef(descriptor.destinationStorageDescriptor);
        // Derived here, not upstream: the queue projects at dequeue, when anything
        // computed per emission would be stale.
        const plannedDestination = plannedKey(descriptor.plan, this.createDestinationKey(descriptor, s3Object));
        // Skip: the destination keeps its file, and a move leaves its source where it is.
        const transfer$ = plannedDestination === null
            ? of<FileCopiedMoved>({ sourceObject: s3Object, destinationObject: s3Object, moved: false, skipped: true })
            : this.transferBytes(descriptor, s3Object, plannedDestination);
        return transfer$.pipe(
            tap(fileCopiedMoved => {
                // First: a throw below must not report a transfer the server already completed as
                // a failure. A skip is not transferred: a paste keeps a skipped cut on the clipboard.
                job.ok = plannedDestination !== null;
                // Before anything below can throw. Published when the move ends.
                if (fileCopiedMoved.moved) {
                    this.noteFoldersLeft(source, descriptor, s3Object);
                    this.noteFoldersToRemove(descriptor, s3Object);
                }
                this.transferProgress.objectCompleted(descriptor, s3Object.key, plannedDestination === null);
                if (fileCopiedMoved.skipped) {
                    return;
                }
                const result: FileTransferResult = { ...fileCopiedMoved, source, destination };
                // Not the subscribers' job: the objects moved whether or not any view
                // is mounted, and this stream outlives both of them.
                this.bucketSearch.invalidate(destination.connectionId, destination.rootId);
                if (result.moved) {
                    this.bucketSearch.invalidate(source.connectionId, source.rootId);
                }
                const item = descriptor.copyMoveItemsHandle.sourceItem;
                // Counted now: folderSettled reads it once every job of the folder is done.
                const inFlight = result.moved && item.isFolder ? this.foldersInFlight.get(descriptor) : undefined;
                if (inFlight) {
                    inFlight.moved++;
                }
                // Drawn with the objects around it: the queue runs outside the zone.
                this.page.later(() => this.publishTransferred(descriptor, s3Object, fileCopiedMoved, result, !!inFlight));
                if (!descriptor.rename) {
                    this.analyticsService.trackFileCopyMove(descriptor.destinationStorageDescriptor.connector);
                }
            }),
        );
    }

    /** What one transferred object changes on the page: its row where it landed, and where it left. */
    private publishTransferred(descriptor: CopyMoveFileDescriptor, s3Object: S3Object, fileCopiedMoved: FileCopiedMoved,
                               result: FileTransferResult, countedInFlight: boolean): void {
        const item = descriptor.copyMoveItemsHandle.sourceItem;
        const destination = result.destination;
        // isFolder from the dragged item, NOT s3Object: this stream emits one
        // result per leaf object, so every s3Object here is a file.
        const destinationParent = absoluteDestinationPrefix(descriptor.destinationPrefix);
        this.changesSubject.next({
            storage: destination,
            parentId: destinationParent,
            entryIsFolder: item.isFolder,
            entry: {
                row: item.isFolder
                    ? folderEntry(descriptor.destinationStorageDescriptor, destinationParent,
                                  topSegment(descriptor.targetName ?? item.name), undefined)
                    : fileEntry(descriptor.destinationStorageDescriptor, destinationParent,
                        fileCopiedMoved.destinationObject),
            },
        });
        if (item.isFolder && fileCopiedMoved.destinationObject) {
            const copied = fileCopiedMoved.destinationObject;
            const landed = parentOf(copied.key);
            const marker = copied.key.endsWith('/');
            this.changesSubject.next({
                storage: destination,
                parentId: landed,
                entryIsFolder: marker,
                entry: { row: marker
                    ? folderEntry(descriptor.destinationStorageDescriptor, landed,
                                  copied.key.slice(landed.length, -1), undefined)
                    : fileEntry(descriptor.destinationStorageDescriptor, landed, copied) },
            });
        }
        if (result.moved) {
            // A folder is not gone until its last object leaves, and this fires once per
            // object — so only a file is reported here, as removed. A folder's source
            // side waits for folderSettled, unless its batch already settled (a retry).
            if (item.isFolder) {
                this.publishObjectLeft(descriptor, s3Object);
            }
            if (!countedInFlight) {
                this.publishSourceChange(descriptor, !item.isFolder);
            }
        }
        this.resultSubject.next(result);
    }

    /** Counts a move out of `descriptor`'s source until the returned function is called, once. */
    private removalStarted(descriptor: CopyMoveFileDescriptor): () => void {
        // A copy leaves nothing behind, and a move into another connection is one by now
        // (clampCrossConnectionMove). Where folders outlive their contents, nothing can empty away.
        if (descriptor.copyMoveItemsHandle.action !== 'move'
            || !this.storage.for(descriptor.sourceStorageDescriptor).capabilities().emptyFoldersVanish) {
            return () => {};
        }
        const storage = storageRef(descriptor.sourceStorageDescriptor);
        const key = storageKey(storage);
        const removal = this.removals.get(key) ?? { storage, running: 0, folderIds: new Set<string>() };
        this.removals.set(key, removal);
        removal.running++;
        let ended = false;
        return () => {
            // A stop already published this one, and a later move counts afresh.
            if (ended || this.removals.get(key) !== removal) { return; }
            ended = true;
            if (--removal.running === 0) {
                this.removals.delete(key);
                this.publishFoldersLeft(removal);
            }
        };
    }

    /**
     * Notes the folders an object's move left: the one it sat in and the one the moved item sat
     * in. They are published once nothing more is moving out of that storage, so after this
     * object's own changes. After a Stop the storage has no count, and nothing is noted.
     */
    private noteFoldersLeft(source: StorageRef, descriptor: CopyMoveFileDescriptor, s3Object: S3Object): void {
        const removal = this.removals.get(storageKey(source));
        if (!removal) {
            return;
        }
        removal.folderIds.add(descriptor.copyMoveItemsHandle.sourceItem.parentId);
        removal.folderIds.add(parentOf(s3Object.key));
    }

    /** A loose file's folder is not noted: only the folder being moved goes with its files. */
    private noteFoldersToRemove(descriptor: CopyMoveFileDescriptor, s3Object: S3Object): void {
        const item = descriptor.copyMoveItemsHandle.sourceItem;
        if (!item.isFolder || !this.storage.for(descriptor.sourceStorageDescriptor).removeEmptiedFolders) {
            return;
        }
        const folders = this.foldersToRemove.get(descriptor) ?? new Set<string>();
        this.foldersToRemove.set(descriptor, folders);
        let folder = s3Object.key.endsWith('/') ? s3Object.key : parentOf(s3Object.key);
        while (folder.startsWith(item.id) && !folders.has(folder)) {
            folders.add(folder);
            folder = parentOf(folder);
        }
    }

    /**
     * Has the connector remove the folders `descriptor`'s objects have left, and answers whether the
     * moved folder went with them. Null when there are none. A failure undoes nothing of the move: the
     * folder stays on screen, as it does in the storage.
     */
    private removeEmptiedFolders(descriptor: CopyMoveFileDescriptor): Promise<boolean> | null {
        const folders = this.foldersToRemove.get(descriptor);
        this.foldersToRemove.delete(descriptor);
        if (!folders) {
            return null;
        }
        const source = descriptor.sourceStorageDescriptor;
        const removing = firstValueFrom(
            defer(() => this.storage.for(source).removeEmptiedFolders!(source, [...folders])), { defaultValue: [] }).then(
            kept => !kept.includes(descriptor.copyMoveItemsHandle.sourceItem.id),
            err => {
                console.error('Removing the folders a move emptied failed', err);
                return false;
            });
        this.removingFolders.add(removing);
        void removing.then(() => this.removingFolders.delete(removing));
        return removing;
    }

    private drawAfter<T>(work: Promise<T>, step: (result: T) => void): void {
        void work.then(result => {
            this.page.later(() => step(result));
            this.page.now();
        });
    }

    private publishFoldersLeft({ storage, folderIds }: Removals): void {
        if (folderIds.size > 0) {
            this.foldersLeftSubject.next({ storage, folderIds: [...folderIds] });
        }
    }

    /**
     * One object of a moved folder left the folder it sat in, so a view showing that folder drops
     * its row. A folder marker names no row: the folder goes with its last object (through
     * folderSettled, or a re-list for one inside it).
     */
    private publishObjectLeft(descriptor: CopyMoveFileDescriptor, s3Object: S3Object): void {
        if (s3Object.key.endsWith('/')) {
            return;
        }
        const parentId = parentOf(s3Object.key);
        this.changesSubject.next({
            storage: storageRef(descriptor.sourceStorageDescriptor),
            parentId,
            entryIsFolder: false,
            entry: { row: fileEntry(descriptor.sourceStorageDescriptor, parentId, s3Object), gone: true },
        });
    }

    /**
     * Publishes a moved folder's source side once its objects have settled. It is named gone only
     * when nothing is known to hold it (`mayBeGone`: the whole listing came through, and the storage
     * kept no directory of it), every object in it moved, and the connector's empty folders vanish.
     */
    private folderSettled(descriptor: CopyMoveFileDescriptor, moving: MovingFolder | undefined, mayBeGone: boolean): void {
        if (!moving || moving.moved === 0) {
            return;
        }
        const source = descriptor.sourceStorageDescriptor;
        const whole = mayBeGone && moving.moved === moving.listed
            && this.storage.for(source).capabilities().emptyFoldersVanish;
        this.publishSourceChange(descriptor, whole);
    }

    /**
     * `gone`: the item left its folder, which views apply without a listing. Otherwise only that
     * something there changed (some objects stayed behind), and a view showing it re-lists.
     */
    private publishSourceChange(descriptor: CopyMoveFileDescriptor, gone: boolean): void {
        const item = descriptor.copyMoveItemsHandle.sourceItem;
        const sourceChange: ExplorerChange = {
            storage: storageRef(descriptor.sourceStorageDescriptor),
            parentId: item.parentId,
            entryIsFolder: item.isFolder,
        };
        if (gone) {
            sourceChange.entry = { row: item, gone: true };
        }
        this.changesSubject.next(sourceChange);
    }

    private createCopyMoveObservable(copyMoveFileDescriptor: CopyMoveFileDescriptor) {
        const item = copyMoveFileDescriptor.copyMoveItemsHandle.sourceItem;
        const sourceKey = item.id;
        if (item.isFolder) {
            // Self-draining: one subscription yields every page. Do NOT add an
            // expand/repeat loop to "get the next page" — that re-drains from each
            // page and copies objects many times over.
            const walk$ = defer(() => this.storage.for(copyMoveFileDescriptor.sourceStorageDescriptor).listPaged(
                copyMoveFileDescriptor.sourceStorageDescriptor,
                sourceKey
            )).pipe(
                tap(page => this.announceCopies(copyMoveFileDescriptor, page.files)),
                mergeMap(page => page.files),
            );
            // A folder moved whole lists nothing: the listing ends, and the batch settles with it.
            return this.movedWhole(copyMoveFileDescriptor).pipe(switchMap(moved => moved ? EMPTY : walk$));
        }
        const file = {
            key: sourceKey,
            bucket: copyMoveFileDescriptor.sourceStorageDescriptor.rootId,
            size: item.size,
            lastModified: item.lastModified,
        } as S3Object;
        return defer(() => {
            this.announceCopies(copyMoveFileDescriptor, [file]);
            return of(file);
        });
    }

    /**
     * A folder moved by one call of its connector's (`moveFolder`), consulted before the walk as
     * Rename consults `rename`: only a move within one connection, through one connector that has
     * it. True once it moved, its rows published as one object's; false, with nothing changed,
     * where it must be walked (the connector found a folder there to merge into, or another drive).
     */
    private movedWhole(descriptor: CopyMoveFileDescriptor): Observable<boolean> {
        const source = descriptor.sourceStorageDescriptor;
        const destination = descriptor.destinationStorageDescriptor;
        const connector = this.storage.for(source);
        if (descriptor.copyMoveItemsHandle.action !== 'move' || !connector.moveFolder
            || source.connectionId !== destination.connectionId || !sameConnector(descriptor)) {
            return of(false);
        }
        const item = descriptor.copyMoveItemsHandle.sourceItem;
        const name = topSegment(descriptor.targetName ?? item.name);
        const destinationId = `${absoluteDestinationPrefix(descriptor.destinationPrefix)}${name}/`;
        return connector.moveFolder(source, item.id, destination, destinationId).pipe(
            take(1),
            tap(moved => {
                if (moved) {
                    this.folderMovedWhole(descriptor, name);
                }
            }),
        );
    }

    /** What a folder moved whole changes: one row of the panel, its row where it landed, and where it left. */
    private folderMovedWhole(descriptor: CopyMoveFileDescriptor, name: string): void {
        const item = descriptor.copyMoveItemsHandle.sourceItem;
        this.transferProgress.objectListed(descriptor, item.id, 0);
        this.transferProgress.objectCompleted(descriptor, item.id);
        const source = storageRef(descriptor.sourceStorageDescriptor);
        const destination = storageRef(descriptor.destinationStorageDescriptor);
        this.bucketSearch.invalidate(destination.connectionId, destination.rootId);
        this.bucketSearch.invalidate(source.connectionId, source.rootId);
        const parentId = absoluteDestinationPrefix(descriptor.destinationPrefix);
        this.page.later(() => {
            this.changesSubject.next({
                storage: destination,
                parentId,
                entryIsFolder: true,
                entry: { row: folderEntry(descriptor.destinationStorageDescriptor, parentId, name, undefined) },
            });
            this.publishSourceChange(descriptor, true);
        });
        if (!descriptor.rename) {
            this.analyticsService.trackFileCopyMove(descriptor.destinationStorageDescriptor.connector);
        }
    }

    private showProgress(): void {
        // Guarded on the dialog, not the batch: a drag mints a batch per dropped item.
        if (this.progressDialogReference) {
            return;
        }
        try {
            this.progressDialogReference = this.dialogService.open(TransferProgressComponent, progressDialogConfig(
                { transferProgressData: this.transferProgress, onCloseRequest: () => this.requestClose() },
                this.transferProgress.title(),
                this.layoutService.isMobile(),
            ));
            this.progressDialogReference.onClose.subscribe(() => {
                this.progressDialogReference = null;
                this.transferProgress.reset();
            });
        } catch (err) {
            // A failed panel must not take the transfer queue down with it.
            console.error('Failed to open the transfer progress dialog', err);
        }
    }

    private createDestinationKey(copyMoveFileDescriptor: CopyMoveFileDescriptor, s3Object: S3Object) {
        const item = copyMoveFileDescriptor.copyMoveItemsHandle.sourceItem;
        const name = copyMoveFileDescriptor.targetName ?? item.name;
        const destinationKey = absoluteDestinationPrefix(copyMoveFileDescriptor.destinationPrefix);
        if (item.isFolder) {
            return folderObjectDestination(destinationKey, item, name, s3Object.key);
        }
        // The id is connector-opaque — a Drive id has no path segments — so only the name
        // is a file name. Empty is refused, as getFileNameFromPath did.
        if (!name) {
            throw new Error('Invalid path format');
        }
        return destinationKey + name;
    }

}
