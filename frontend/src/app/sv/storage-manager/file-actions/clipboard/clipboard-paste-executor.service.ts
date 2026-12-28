import { Injectable } from '@angular/core';
import { ClipboardContents, ExplorerClipboardService } from './explorer-clipboard.service';
import { CopyMoveFileDescriptor } from '../../../common/directives/file-drop-area/dropped-files';
import { FileCopyMoveService } from '../file-copy-move/file-copy-move.service';
import { absoluteDestinationPrefix } from '../file-copy-move/destination-prefix';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { ConnectionScope, sameStorage, storageRef } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { refuseIntoItselfElsewhere, refuseTransfer } from '../../common/transfer-guards';
import { S3LocalConnectionService } from '../../connectors/s3/extension/s3-local-connection.service';
import { HostAccessService } from '../../service/host-access.service';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { commandShortcut } from '../../common/keyboard/shortcuts';
import { firstValueFrom } from 'rxjs';
import { WritePreflightService } from '../write-preflight/write-preflight.service';
import { WritePlan, withPlan } from '../write-preflight/write-plan';
import { UndoService } from '../undo/undo.service';
import { FolderDeletions } from '../delete-object/folder-deletions.service';

type TransferDestination = { storageDescriptor: ConnectionScope; prefix: string };

type RunWording = { verb: string; done: string; failed: string; crossMove: string };

const PASTE_WORDING: RunWording = {
    verb: 'paste',
    done: 'pasted',
    failed: 'Paste failed',
    crossMove: "Cut items can't be pasted into a different connection. Copy them instead, then delete the originals.",
};

/** What a run dispatched; 'crossMove' when it refused a move into another connection. */
type RunOutcome = { refused: ExplorerItem[]; allowed: ExplorerItem[]; settled: Promise<boolean[]> } | 'crossMove' | null;

@Injectable()
export class ClipboardPasteExecutorService {

    /** Which paste holds each contents; a mid-batch drop moves the marker to the replacement. */
    private readonly inFlight = new Map<ClipboardContents, symbol>();

    constructor(
        private clipboard: ExplorerClipboardService,
        private copyMove: FileCopyMoveService,
        private messages: AppMessagesService,
        private analytics: AnalyticsService,
        private s3LocalConnectionService: S3LocalConnectionService,
        private hostAccess: HostAccessService,
        private storage: ConnectorRegistry,
        private preflight: WritePreflightService,
        private undo: UndoService,
        private deletions: FolderDeletions,
    ) {
        this.copyMove.itemSucceeded$.subscribe(descriptor => this.onItemSucceeded(descriptor));
    }

    async paste(destination: TransferDestination): Promise<void> {
        const held = this.clipboard.contents;
        // Keyed on the hold, not a flag: a different cut must still paste.
        if (!held || this.inFlight.has(held)) {
            return;
        }
        const paste = Symbol();
        this.inFlight.set(held, paste);
        try {
            await this.pasteHeld(held, destination);
        } finally {
            for (const [contents, holder] of this.inFlight) {
                if (holder === paste) {
                    this.inFlight.delete(contents);
                }
            }
        }
    }

    /** Copies or moves items without taking them from the clipboard; a held cut still drops what this moves. */
    async transfer(contents: ClipboardContents, destination: TransferDestination): Promise<void> {
        const crossMove = commandShortcut('moveToPane').refusals.otherConnection;
        await this.run(contents, destination, contents.action === 'copy'
            ? { verb: 'copy', done: 'copied', failed: 'Copy failed', crossMove }
            : { verb: 'move', done: 'moved', failed: 'Move failed', crossMove });
    }

    private onItemSucceeded(descriptor: CopyMoveFileDescriptor): void {
        const held = this.clipboard.contents;
        // Fires for every transfer, drag-and-drop included, when nothing is held.
        if (!held || descriptor.copyMoveItemsHandle.action !== 'move') {
            return;
        }
        if (!sameStorage(descriptor.sourceStorageDescriptor, held.storageDescriptor)) {
            return;
        }
        const remaining = held.items.filter(
            item => item.id !== descriptor.copyMoveItemsHandle.sourceItem.id);
        if (remaining.length === held.items.length) {
            return;
        }
        this.replaceHold(held, remaining);
    }

    private replaceHold(held: ClipboardContents, remaining: ExplorerItem[]): void {
        const holder = this.inFlight.get(held);
        if (remaining.length > 0) {
            this.clipboard.set(held.storageDescriptor, remaining, held.action);
        } else {
            this.clipboard.clear();
        }
        if (holder === undefined) {
            return;
        }
        this.inFlight.delete(held);
        const replacement = this.clipboard.contents;
        if (replacement) {
            this.inFlight.set(replacement, holder);
        }
    }

    private async pasteHeld(held: ClipboardContents, destination: TransferDestination): Promise<void> {
        const crossConnection = held.storageDescriptor.connectionId !== destination.storageDescriptor.connectionId;
        const outcome = await this.run(held, destination, PASTE_WORDING);
        if (outcome === 'crossMove') {
            this.analytics.trackClipboardPaste(held.action, true);
            return;
        }
        if (!outcome) {
            return;
        }
        const { refused, allowed, settled } = outcome;

        this.analytics.trackClipboardPaste(held.action, crossConnection);
        if (held.action !== 'move') {
            return;
        }

        const outcomes = await settled;
        // A cut made while this paste was in flight is the user's newer intent.
        if (this.clipboard.contents !== held) {
            return;
        }
        const remaining = [...refused, ...allowed.filter((_, i) => !outcomes[i])];
        if (remaining.length > 0) {
            this.clipboard.set(held.storageDescriptor, remaining, 'move');
        } else {
            this.clipboard.clear();
        }
    }

    private async run(
        contents: ClipboardContents,
        destination: TransferDestination,
        wording: RunWording,
    ): Promise<RunOutcome> {
        const crossConnection = contents.storageDescriptor.connectionId !== destination.storageDescriptor.connectionId;
        // Only a move is refused: copy-then-delete cannot be atomic, and an interrupted run would
        // leave originals deleted with no record of which.
        if (crossConnection && contents.action === 'move') {
            this.messages.showInfo(wording.crossMove);
            return 'crossMove';
        }

        const destinationPrefix = absoluteDestinationPrefix(destination.prefix);
        const refusal = this.deletions.refusalFor(storageRef(contents.storageDescriptor), contents.items.map(item => item.id))
            ?? this.deletions.refusalInto(storageRef(destination.storageDescriptor),
                ...contents.items.map(item => destinationPrefix + item.name + (item.isFolder ? '/' : '')));
        if (refusal) {
            this.messages.showInfo(refusal);
            return null;
        }
        // A delete still waiting out its Undo goes first: this may write where it is.
        await this.undo.flush();
        const inSameStorage = sameStorage(contents.storageDescriptor, destination.storageDescriptor);
        let destinationAncestorIds: string[] = [];

        // Every caller is fire-and-forget, so a rejection here would otherwise be silent.
        try {
            const destinationRecord = await this.s3LocalConnectionService.getConnectionNonObservable(
                destination.storageDescriptor.connectionId);
            if (destinationRecord && !(await this.hostAccess.ensureFor(destinationRecord))) {
                return null;
            }
            if (inSameStorage) {
                const sd = destination.storageDescriptor;
                destinationAncestorIds = (await firstValueFrom(
                    this.storage.for(sd).ancestors(sd, destinationPrefix))).map(i => i.id);
            }
        } catch (err) {
            this.messages.showError(err, wording.failed);
            return null;
        }

        const allowed: ExplorerItem[] = [];
        const refused: ExplorerItem[] = [];
        let firstReason: string | null = null;

        for (const item of contents.items) {
            const reason = refuseTransfer(item, destinationAncestorIds, inSameStorage)
                ?? await firstValueFrom(refuseIntoItselfElsewhere(this.storage, contents.storageDescriptor,
                    destination.storageDescriptor, item, destinationPrefix));
            if (reason === null) {
                allowed.push(item);
            } else {
                refused.push(item);
                firstReason ??= reason;
            }
        }

        if (refused.length > 0) {
            this.messages.showWarn(refused.length === 1
                ? `Cannot ${wording.verb} ${refused[0].name} — ${firstReason}.`
                : `${refused.length} items not ${wording.done} — ${firstReason}.`);
        }
        if (allowed.length === 0) {
            return null;
        }

        let plan: WritePlan | null;
        try {
            plan = await firstValueFrom(this.preflight.planTransfer(
                contents.storageDescriptor, destination.storageDescriptor, destinationPrefix, allowed));
        } catch (err) {
            this.messages.showError(err, wording.failed);
            return null;
        }
        // Cancelled at the conflict prompt: nothing is written, and a cut stays held.
        if (!plan) {
            return null;
        }

        const batchId = crypto.randomUUID();
        const descriptors = allowed.map(item => withPlan({
            sourceStorageDescriptor: contents.storageDescriptor,
            copyMoveItemsHandle: { sourceItem: item, action: contents.action },
            destinationStorageDescriptor: destination.storageDescriptor,
            destinationPrefix: destination.prefix,
            batchId,
        }, plan));
        // Detached rather than awaited: a copy returns as soon as it is dispatched, and
        // waiting here would hold the in-flight guard for the length of the transfer.
        const settled = Promise.all(descriptors.map(descriptor => this.copyMove.copyMove(descriptor)));
        void settled.then(outcomes => {
            this.storage.for(destination.storageDescriptor).releaseBatch(batchId);
            this.copyMove.offerMoveUndo(descriptors, outcomes);
        });
        return { refused, allowed, settled };
    }
}
