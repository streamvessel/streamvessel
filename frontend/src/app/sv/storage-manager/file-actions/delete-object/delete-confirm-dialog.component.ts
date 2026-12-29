import { AfterViewInit, Component, ElementRef, NgZone, OnDestroy, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { catchError, EMPTY, from, mergeMap, Subscription, takeWhile, tap } from 'rxjs';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { moveToTrashLabel } from '../../connectors/connection-types';
import { callInsideZone, outsideZone } from '../../../../utils/zone';
import { DeleteQuestion } from './delete-confirm.service';

/** How many names the prompt lists before "and N more". */
export const LISTED_NAMES = 5;

/** Past this many objects the count stops: "more than 10,000" says enough, and costs no more pages. */
export const COUNT_LIMIT = 10_000;

/** What the selected folders hold, as counted so far. */
export interface FolderTally {
    objects: number;
    bytes: number;
    /** Every folder's listing has drained. */
    done: boolean;
    /** The count stopped at COUNT_LIMIT; `objects` and `bytes` are a floor. */
    capped: boolean;
}

@Component({
    selector: 'app-delete-confirm-dialog',
    templateUrl: './delete-confirm-dialog.component.html',
    styles: [`
        .delete-names { margin: 0 0 .75rem; padding-left: 1.25rem; }
        .delete-names li { overflow-wrap: anywhere; }
        .delete-actions { display: flex; gap: .5rem; justify-content: flex-end; }
        @media (max-width: 480px) {
            .delete-actions { flex-direction: column-reverse; }
            .delete-actions ::ng-deep .p-button { width: 100%; }
        }
    `],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class DeleteConfirmDialogComponent implements AfterViewInit, OnDestroy {

    @ViewChild('cancelButton', { read: ElementRef }) private cancelButton?: ElementRef<HTMLElement>;

    readonly items: readonly ExplorerItem[];
    readonly folders: number;
    /** "the Zoom trash" when the delete moves there rather than deleting for good. */
    readonly trashName: string | null;
    /** Show deleted can bring these back (`restorableNote`); null where the delete is for good. */
    readonly restorable: string | null;
    /** Null until counting starts, and for good where the connector cannot list a folder. */
    tally: FolderTally | null = null;
    private counting?: Subscription;

    constructor(config: DynamicDialogConfig<DeleteQuestion>,
                private ref: DynamicDialogRef,
                registry: ConnectorRegistry,
                zone: NgZone) {
        this.items = config.data.items;
        this.trashName = config.data.trashName ?? null;
        this.restorable = config.data.restorable ?? null;
        this.folders = this.items.filter(item => item.isFolder).length;
        if (this.folders > 0) {
            this.count(config.data.storageDescriptor, registry, zone);
        }
    }

    get acceptLabel(): string {
        return this.trashName ? moveToTrashLabel(this.trashName) : 'Delete';
    }

    get afterwards(): string {
        if (this.folders === 0) {
            return this.restorable ? `You'll have 5 seconds to undo. ${this.restorable}` : "You'll have 5 seconds to undo.";
        }
        if (this.trashName) { return 'It starts right away.'; }
        return this.restorable ? `It starts right away. ${this.restorable}` : 'This cannot be undone.';
    }

    get listed(): readonly ExplorerItem[] {
        return this.items.slice(0, LISTED_NAMES);
    }

    get unlisted(): number {
        return Math.max(0, this.items.length - LISTED_NAMES);
    }

    /** Where the item is, as the user reads it: a search can list two files of one name. */
    pathOf(item: ExplorerItem): string {
        return (item.displayPath || item.name).replace(/\/$/, '');
    }

    ngAfterViewInit(): void {
        // Enter must never be the key that deletes: Cancel has the focus.
        const host = this.cancelButton?.nativeElement;
        (host?.querySelector('button') ?? host)?.focus();
    }

    ngOnDestroy(): void {
        this.counting?.unsubscribe();
    }

    confirm(): void {
        this.ref.close(true);
    }

    cancel(): void {
        this.ref.close(false);
    }

    /**
     * Totals every object under the selected folders, page by page, so a large folder shows a
     * growing count rather than nothing. `listPaged` is self-draining: every page is summed, never
     * only the first. Deleting does not wait on it, and closing the dialog stops it.
     */
    private count(scope: ConnectionScope, registry: ConnectorRegistry, zone: NgZone): void {
        const tally: FolderTally = { objects: 0, bytes: 0, done: false, capped: false };
        this.tally = tally;
        const connector = registry.for(scope);
        this.counting = from(outermost(this.items.filter(item => item.isFolder))).pipe(
            mergeMap(folder => connector.listPaged(scope, folder.id).pipe(
                // Started inside, which predates the interceptors entering the zone for a 401: harmless, one pass.
                callInsideZone(zone)), 2),
            // Subscribed outside the zone, so the SDK's turns run no change detection; each page
            // comes back in once, which is what redraws the count.
            outsideZone(zone),
            tap(page => {
                for (const file of page.files) {
                    if (!file.key.endsWith('/')) {
                        tally.objects++;
                        tally.bytes += file.size ?? 0;
                    }
                }
                tally.capped = tally.objects >= COUNT_LIMIT;
            }),
            // Checked after the page that crossed the limit, so no page past it is asked for.
            takeWhile(() => !tally.capped),
            catchError(() => {
                // A folder that cannot be listed leaves nothing trustworthy to show.
                this.tally = null;
                return EMPTY;
            }),
        ).subscribe({
            complete: () => tally.done = true,
        });
    }
}

/** The folders not inside another selected folder, so nothing is counted twice. */
function outermost(folders: readonly ExplorerItem[]): ExplorerItem[] {
    return folders.filter(folder => !folders.some(other => other !== folder && folder.id.startsWith(other.id)));
}
