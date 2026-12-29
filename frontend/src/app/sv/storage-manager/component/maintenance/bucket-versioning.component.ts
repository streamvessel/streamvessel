import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnChanges, OnDestroy, inject } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Subscription, combineLatest } from 'rxjs';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { scopeFor } from '../../service/maintenance.service';
import { BucketVersioningStore, KnownVersioning } from '../../service/bucket-versioning-store.service';
import { BucketVersioningFacts } from '../../service/dto/object-version';
import { historyOffered } from '../../file-actions/version-history/version-history-access';
import { ConnectionScope } from '../../common/connection-scope';
import {
    DEFAULT_OLD_VERSION_DAYS, isVersioningNotSupported, NO_VERSIONING_TO_TURN_ON, VERSIONING_WARNING, VersioningRequestsService,
} from '../../../assistant/versioning-requests/versioning-requests.service';
import { summarizeError } from '../../../../service/app-messages.service';
import {
    lifecycleFact, SUSPEND_WARNING, unchangeableReason, versioningReading, VersioningReading,
} from './bucket-versioning-wording';

/**
 * The bucket's versioning beside its exposure, uploads and size: its state, the facts that bind it
 * (MFA delete, Object Lock, the lifecycle rule) and, where the backend allows it, Turn on or Suspend
 * behind a confirmation that names what each costs. Owners only.
 */
@Component({
    selector: 'app-bucket-versioning',
    template: `
        <section class="m-section" data-testid="maintenance-versioning" *ngIf="shown">
            <div class="m-section-label">
                <span class="m-section-title"><i class="sv-icon sv-icon-history" aria-hidden="true"></i>Versioning</span>
                <span class="m-section-meta">Old versions of each file, kept by the storage.</span>
            </div>
            <div class="m-section-body">
                <span *ngIf="loading" class="m-muted">Checking…</span>
                <ng-container *ngIf="!loading">
                    <div class="m-reading" data-testid="maintenance-versioning-status" [attr.data-status]="status ?? 'UNKNOWN'">
                        <span class="m-reading-label">Status</span>
                        <p-tag [severity]="reading.severity" [value]="reading.label"></p-tag>
                        <span class="m-small">{{ reading.detail }}</span>
                    </div>
                    <div *ngIf="facts?.mfaDelete || facts?.objectLock" class="m-reading" data-testid="maintenance-versioning-locks">
                        <span class="m-reading-label">Protection</span>
                        <p-tag *ngIf="facts?.mfaDelete" severity="secondary" value="MFA delete" data-testid="maintenance-versioning-mfa"></p-tag>
                        <p-tag *ngIf="facts?.objectLock" severity="secondary" value="Object Lock" data-testid="maintenance-versioning-lock"></p-tag>
                    </div>
                    <div *ngIf="lifecycle" class="m-reading" data-testid="maintenance-versioning-lifecycle">
                        <span class="m-reading-label">Old versions</span>
                        <span class="m-small">{{ lifecycle }}</span>
                    </div>

                    <div *ngIf="facts?.canChange && !asking" class="versioning-actions">
                        <button *ngIf="status !== 'ON'" pButton type="button" class="p-button-outlined p-button-sm"
                                label="Turn on" data-testid="maintenance-versioning-on" (click)="ask('on')"></button>
                        <button *ngIf="status === 'ON'" pButton type="button" class="p-button-outlined p-button-sm p-button-warning"
                                label="Suspend" data-testid="maintenance-versioning-suspend" (click)="ask('suspend')"></button>
                    </div>
                    <small *ngIf="cannotChange" class="text-color-secondary" data-testid="maintenance-versioning-why">{{ cannotChange }}</small>

                    <div *ngIf="asking" class="sv-note sv-note-warn versioning-confirm" role="alertdialog"
                         data-testid="maintenance-versioning-confirm">
                        <div class="versioning-confirm-text">
                            <strong>{{ asking === 'on' ? 'Turn on versioning?' : 'Suspend versioning?' }}</strong>
                            <span>{{ asking === 'on' ? versioningWarning : suspendWarning }}</span>
                            <app-old-version-days *ngIf="asking === 'on'" [(days)]="days"></app-old-version-days>
                            <div class="versioning-confirm-actions">
                                <button pButton type="button" class="p-button-text p-button-sm" label="Cancel"
                                        data-testid="maintenance-versioning-cancel" (click)="asking = null"></button>
                                <button pButton type="button" class="p-button-sm" [class.p-button-warning]="asking === 'suspend'"
                                        [label]="asking === 'on' ? 'Turn on' : 'Suspend'" [loading]="changing"
                                        data-testid="maintenance-versioning-apply" (click)="apply()"></button>
                            </div>
                        </div>
                    </div>
                    <small *ngIf="problem" class="versioning-problem" role="alert" data-testid="maintenance-versioning-problem">{{ problem }}</small>
                </ng-container>
            </div>
        </section>
    `,
    styleUrls: ['./bucket-versioning.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class BucketVersioningComponent implements OnChanges, OnDestroy {
    @Input() connection: S3Connection | null = null;
    @Input() bucket: string | null = null;

    private readonly store = inject(BucketVersioningStore);
    private readonly requests = inject(VersioningRequestsService);
    private readonly changeDetector = inject(ChangeDetectorRef);
    private subscription: Subscription | null = null;
    private scope: ConnectionScope | null = null;

    readonly versioningWarning = VERSIONING_WARNING;
    readonly suspendWarning = SUSPEND_WARNING;

    shown = false;
    loading = false;
    status: KnownVersioning | undefined;
    facts: BucketVersioningFacts | null = null;
    /** The change waiting on its confirmation. */
    asking: 'on' | 'suspend' | null = null;
    changing = false;
    problem: string | null = null;
    days = DEFAULT_OLD_VERSION_DAYS;

    get reading(): VersioningReading { return versioningReading(this.status, this.facts); }
    get lifecycle(): string | null { return lifecycleFact(this.facts); }
    get cannotChange(): string | null { return unchangeableReason(this.facts); }

    ngOnChanges(): void {
        const connection = this.connection;
        this.scope = connection && this.bucket
            // The bucket picker's rule: an account connection is owned only when it says so.
            ? { ...scopeFor(connection, this.bucket), ownsConnection: connection.type === ConnectionTypeEnum.cloud
                ? connection.owned === true : connection.owned !== false }
            : null;
        this.asking = null;
        this.problem = null;
        this.read();
    }

    ngOnDestroy(): void {
        this.subscription?.unsubscribe();
    }

    ask(change: 'on' | 'suspend'): void {
        this.problem = null;
        this.days = DEFAULT_OLD_VERSION_DAYS;
        this.asking = change;
    }

    /** Sends the confirmed change, then reads the bucket again: the backend says what it now is. */
    apply(): void {
        const scope = this.scope;
        if (!scope || !this.asking || this.changing) { return; }
        this.changing = true;
        const change$ = this.asking === 'on'
            ? this.requests.turnOn(scope.connectionId, scope.rootId, this.days)
            : this.requests.suspend(scope.connectionId, scope.rootId);
        change$.subscribe({
            next: () => {
                this.changing = false;
                this.asking = null;
                this.read();
            },
            error: (error: unknown) => {
                this.changing = false;
                this.problem = error instanceof HttpErrorResponse && isVersioningNotSupported(error)
                    ? NO_VERSIONING_TO_TURN_ON
                    : summarizeError(error, 'Versioning could not be changed');
                this.changeDetector.markForCheck();
            },
        });
    }

    private read(): void {
        this.subscription?.unsubscribe();
        this.subscription = null;
        const scope = this.scope;
        // The bucket's versioning is the owner's to change; a share's history does not reach it.
        this.shown = historyOffered(scope) && !!scope?.ownsConnection;
        if (!this.shown || !scope) { return; }
        this.loading = true;
        this.subscription = combineLatest([this.store.status(scope), this.store.facts(scope)]).subscribe(([status, facts]) => {
            this.loading = false;
            this.status = facts?.status ?? status;
            this.facts = facts;
            this.changeDetector.markForCheck();
        });
    }
}
