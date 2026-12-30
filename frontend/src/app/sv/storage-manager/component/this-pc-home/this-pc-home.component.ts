import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { DiskSpace, LocalDisk } from '../../../../service/runtime/local-disk';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { diskRootLabel, isDriveRootId, isPinRootId, THIS_PC_ID } from '../../connectors/disk/disk-ids';
import { compactBytes } from '../../common/format-bytes';
import { ExplorerPanesService } from '../../service/explorer-panes.service';

/** One place of This PC's starting view: a folder (Home, Documents, a pin) or a drive. */
export interface ThisPcPlace {
    rootId: string;
    label: string;
    icon: string;
    /** A drive's size and free bytes: undefined while they are read, null where they could not be. */
    space?: DiskSpace | null;
}

/**
 * This PC's starting view (`/this-pc`), as Windows' File Explorer opens This PC: the folders
 * (Home, the known folders, the pins) and, on Windows, the drives with their free space. Opening
 * one opens the explorer on that root, in place of the workspace, as Open on a connection does.
 * The roots come from the connector; each drive's space from one `LocalDisk.space` call, after
 * the places are drawn, so a slow drive never holds the view.
 */
@Component({
    selector: 'app-this-pc-home',
    templateUrl: './this-pc-home.component.html',
    styleUrls: ['./this-pc-home.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class ThisPcHomeComponent implements OnInit {

    folders: ThisPcPlace[] = [];
    drives: ThisPcPlace[] = [];
    loading = true;
    failed = false;

    constructor(private registry: ConnectorRegistry,
                private disk: LocalDisk,
                private panes: ExplorerPanesService,
                private router: Router,
                private changes: ChangeDetectorRef,
                private destroyRef: DestroyRef) {
    }

    ngOnInit(): void {
        this.load();
    }

    load(): void {
        this.loading = true;
        this.failed = false;
        this.registry.for({ connectionId: THIS_PC_ID, rootId: '', connector: 'disk' })
            .listRoots(THIS_PC_ID)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: roots => {
                    this.folders = roots.filter(id => !isDriveRootId(id)).map(id => placeOf(id));
                    this.drives = roots.filter(isDriveRootId).map(id => placeOf(id));
                    this.loading = false;
                    this.changes.markForCheck();
                    this.readSpace();
                },
                error: () => {
                    this.loading = false;
                    this.failed = true;
                    this.changes.markForCheck();
                },
            });
    }

    open(place: ThisPcPlace): void {
        // `openAt` replaces the panes it is given, so it waits for them to be read back.
        void this.panes.whenHydrated.then(() => {
            // The scope the bucket selector emits for This PC, connector and all: a pane that
            // starts on a scope without it watches nothing (the watch keys on the first scope).
            this.panes.openAt({ connectionId: THIS_PC_ID, rootId: place.rootId, connector: 'disk' });
            void this.router.navigate(['s3-explorer']);
        });
    }

    /** "120 GB free of 476 GB", or nothing while it is read or where it could not be. */
    spaceText(place: ThisPcPlace): string {
        const space = place.space;
        return space ? `${compactBytes(space.free)} free of ${compactBytes(space.total)}` : '';
    }

    /** How full the drive is, 0 to 100. */
    usedPercent(place: ThisPcPlace): number {
        const space = place.space;
        return space ? Math.round((space.total - space.free) / space.total * 100) : 0;
    }

    placeId(_index: number, place: ThisPcPlace): string {
        return place.rootId;
    }

    private readSpace(): void {
        const drives = this.drives;
        if (drives.length === 0) return;
        const settle = (spaces: (DiskSpace | null)[]) => {
            // The roots listed again meanwhile: these answers are for drives no longer drawn.
            if (this.drives !== drives) return;
            this.drives = drives.map((drive, i) => ({ ...drive, space: spaces[i] ?? null }));
            this.changes.markForCheck();
        };
        this.disk.space(drives.map(drive => drive.rootId)).then(settle, () => settle([]));
    }
}

function placeOf(rootId: string): ThisPcPlace {
    const icon = isDriveRootId(rootId) ? 'sv-icon-hard-drive' : isPinRootId(rootId) ? 'sv-icon-pin' : 'sv-icon-folder';
    return { rootId, label: diskRootLabel(rootId), icon };
}
