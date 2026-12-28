import { Component, DestroyRef, inject, Input, OnChanges, OnInit, SimpleChanges, ChangeDetectionStrategy } from '@angular/core';
import { distinctUntilChanged, map, merge } from 'rxjs';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { maintenanceFor } from '../../../../service/maintenance-enabled';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { MaintenanceResultStore } from '../../service/maintenance-result.store';
import { STALE_UPLOAD_DAYS } from '../../common/stale-upload';

/**
 * Reads the store, nothing else: whatever the Connections list knows, this shows, except an
 * account connection's results while the server has maintenance switched off.
 */
@Component({
    selector: 'app-maintenance-alert-banner',
    templateUrl: './maintenance-alert-banner.component.html',
    styleUrls: ['./maintenance-alert-banner.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class MaintenanceAlertBannerComponent implements OnInit, OnChanges {
    /**
     * The device connections' ids, from the Connections list; null until it is read. While the
     * server has maintenance off only their results show, so an old account warning never does,
     * even when the account part of the list could not be read.
     */
    @Input() deviceConnectionIds: readonly string[] | null = null;

    visible = false;
    connectionsWithUploads = 0;
    total = 0;
    stale = 0;
    publicCount = 0;
    oldestCheckedAt = '';
    readonly staleDays = STALE_UPLOAD_DAYS;
    private mostStale: string | null = null;
    private firstPublicConnection: string | null = null;
    private readonly destroyRef = inject(DestroyRef);
    private readonly server = inject(ServerFeatures);
    private initialized = false;

    constructor(private store: MaintenanceResultStore, private router: Router) {
    }

    ngOnInit(): void {
        this.initialized = true;
        // server.changes$ emits at once, which is the first load.
        const accountSwitch$ = this.server.changes$.pipe(map(() => maintenanceFor(this.server, true)), distinctUntilChanged());
        merge(this.store.changes$, accountSwitch$)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(() => void this.load());
    }

    /** The ids matter only while account results are left out, and only when they changed. */
    ngOnChanges(changes: SimpleChanges): void {
        const ids = changes['deviceConnectionIds'];
        if (!this.initialized || !ids || maintenanceFor(this.server, true)
            || ids.previousValue?.join() === ids.currentValue?.join()) {
            return;
        }
        void this.load();
    }

    review(): void {
        const target = this.mostStale ?? this.firstPublicConnection;
        if (target) {
            void this.router.navigate(['maintenance'], { queryParams: { connection: target } });
        }
    }

    later(): void {
        void this.store.dismiss({ dismissedTotal: this.total, dismissedStale: this.stale, dismissedPublic: this.publicCount });
    }

    private async load(): Promise<void> {
        const shown = this.shownFilter();
        if (!shown) {
            this.visible = false;
            return;
        }
        const [allSummaries, allExposure, dismissal] = await Promise.all([
            this.store.all(),
            this.store.allExposure(),
            this.store.getDismissal(),
        ]);
        const summaries = Object.fromEntries(Object.entries(allSummaries).filter(([id]) => shown(id)));
        const exposureSummaries = Object.fromEntries(Object.entries(allExposure).filter(([id]) => shown(id)));
        const holding = Object.entries(summaries).filter(([, s]) => s.total > 0);
        this.connectionsWithUploads = holding.length;
        this.total = holding.reduce((sum, [, s]) => sum + s.total, 0);
        this.stale = holding.reduce((sum, [, s]) => sum + s.stale, 0);
        this.oldestCheckedAt = holding.map(([, s]) => s.checkedAt).sort()[0] ?? '';
        this.mostStale = holding
            .sort(([, a], [, b]) => b.stale - a.stale || b.total - a.total)
            .map(([id]) => id)[0] ?? null;

        const exposed = Object.entries(exposureSummaries).filter(([, s]) => s.publicBuckets.length > 0);
        this.publicCount = exposed.reduce((sum, [, s]) => sum + s.publicBuckets.length, 0);
        this.firstPublicConnection = exposed.map(([id]) => id)[0] ?? null;

        const dismissed = !!dismissal
            && dismissal.dismissedTotal === this.total
            && dismissal.dismissedStale === this.stale
            && (dismissal.dismissedPublic ?? 0) === this.publicCount;
        this.visible = (holding.length > 0 || this.publicCount > 0) && !dismissed;
    }

    /** Which connections' results count: all of them, the device ones, or null (not known yet). */
    private shownFilter(): ((connectionId: string) => boolean) | null {
        if (maintenanceFor(this.server, true)) {
            return () => true;
        }
        if (!this.deviceConnectionIds) {
            return null;
        }
        const device = new Set(this.deviceConnectionIds);
        return id => device.has(id);
    }
}
