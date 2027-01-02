import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnChanges, OnDestroy, inject } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Subject, Subscription, combineLatest } from 'rxjs';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { MaintenanceService, scopeFor } from '../../service/maintenance.service';
import { MaintenanceResultStore } from '../../service/maintenance-result.store';
import { HistorySize, historyNeedsAttention } from '../../service/dto/history-size';
import { BucketVersioningStore, KnownVersioning } from '../../service/bucket-versioning-store.service';
import { BucketVersioningFacts } from '../../service/dto/object-version';
import { historyOffered } from '../../file-actions/version-history/version-history-access';
import { ConnectionScope } from '../../common/connection-scope';
import {
    DEFAULT_OLD_VERSION_DAYS, isVersioningNotSupported, NO_VERSIONING_TO_TURN_ON, VERSIONING_WARNING, VersioningRequestsService,
} from '../../../assistant/versioning-requests/versioning-requests.service';
import { summarizeError } from '../../../../service/app-messages.service';
import {
    EXPIRY_WARNING, expiryFailureMessage, HISTORY_ATTENTION_NOTE, HISTORY_GAP_NOTE, historyFailureMessage, historyLabel,
    lifecycleFact, SUSPEND_WARNING, unchangeableReason, versioningReading, VersioningReading,
} from './bucket-versioning-wording';
import { actionLabel } from '../../common/bucket-size-wording';

/** What each change's confirmation says. */
const CONFIRMATIONS: Record<'on' | 'suspend' | 'expire', { title: string; text: string; label: string }> = {
    on: { title: 'Turn on versioning?', text: VERSIONING_WARNING, label: 'Turn on' },
    suspend: { title: 'Suspend versioning?', text: SUSPEND_WARNING, label: 'Suspend' },
    expire: { title: 'Expire old versions?', text: EXPIRY_WARNING, label: 'Add the rule' },
};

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
                        <button *ngIf="expiryOffered && !asking" pButton type="button" class="p-button-text p-button-sm"
                                label="Expire old versions" data-testid="maintenance-versioning-expire" (click)="ask('expire')"></button>
                    </div>
                    <div *ngIf="historyShown" class="m-reading history-reading" data-testid="maintenance-versioning-history">
                        <span class="m-reading-label">History size</span>
                        <span class="history-figures">
                            <span *ngIf="history" class="m-figure" data-testid="maintenance-versioning-history-size"
                                  [class.history-attention]="needsAttention">{{ historyLabel(history) }}</span>
                            <span *ngIf="!history" class="m-small">{{ measuring ? 'Counting…' : 'Not measured' }}</span>
                            <span *ngIf="history" class="m-small" data-testid="maintenance-versioning-history-when">
                                {{ history.passes > 1 ? 'counted in ' + history.passes + ' passes' : 'counted' }} &#183; {{ history.measuredAt | date:'medium' }}</span>
                        </span>
                        <span class="history-actions">
                            <button *ngIf="!measuring" pButton type="button" class="p-button-outlined p-button-sm"
                                    [label]="historyActionLabel(history)" data-testid="maintenance-versioning-history-measure"
                                    (click)="measureHistory()"></button>
                            <button *ngIf="measuring" pButton type="button" class="p-button-outlined p-button-sm p-button-danger"
                                    label="Stop" data-testid="maintenance-versioning-history-stop" (click)="stopHistory()"></button>
                            <i class="pi pi-spin pi-spinner" *ngIf="measuring" aria-label="Counting"></i>
                        </span>
                    </div>
                    <small *ngIf="needsAttention" class="history-attention" data-testid="maintenance-versioning-history-attention">{{ attentionNote }}</small>
                    <small *ngIf="history" class="text-color-secondary" data-testid="maintenance-versioning-history-note">{{ historyGapNote }}</small>
                    <small *ngIf="historyProblem" class="versioning-problem" role="alert" data-testid="maintenance-versioning-history-problem">{{ historyProblem }}</small>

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
                            <strong>{{ confirm.title }}</strong>
                            <span>{{ confirm.text }}</span>
                            <app-old-version-days *ngIf="asking !== 'suspend'" [(days)]="days"></app-old-version-days>
                            <div class="versioning-confirm-actions">
                                <button pButton type="button" class="p-button-text p-button-sm" label="Cancel"
                                        data-testid="maintenance-versioning-cancel" (click)="asking = null"></button>
                                <button pButton type="button" class="p-button-sm" [class.p-button-warning]="asking === 'suspend'"
                                        [label]="confirm.label" [loading]="changing"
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
    private readonly maintenance = inject(MaintenanceService);
    private readonly results = inject(MaintenanceResultStore);
    private subscription: Subscription | null = null;
    private scope: ConnectionScope | null = null;

    readonly historyLabel = historyLabel;
    readonly historyActionLabel = actionLabel;
    readonly historyGapNote = HISTORY_GAP_NOTE;
    readonly attentionNote = HISTORY_ATTENTION_NOTE;

    shown = false;
    loading = false;
    status: KnownVersioning | undefined;
    facts: BucketVersioningFacts | null = null;
    /** The change waiting on its confirmation. */
    asking: 'on' | 'suspend' | 'expire' | null = null;
    changing = false;
    problem: string | null = null;
    days = DEFAULT_OLD_VERSION_DAYS;
    /** The stored or running history size of this bucket. */
    history: HistorySize | undefined;
    measuring = false;
    historyProblem: string | null = null;
    private walk: { stop: Subject<void>; sub: Subscription } | null = null;
    /** Bumped by a change of bucket and by every walk, so a stored reading that answers late never replaces a newer one. */
    private historyGeneration = 0;

    get reading(): VersioningReading { return versioningReading(this.status, this.facts); }
    get lifecycle(): string | null { return lifecycleFact(this.facts); }
    get cannotChange(): string | null { return unchangeableReason(this.facts); }

    /** Where old versions are kept until deleted and the owner may change the bucket: one rule, added beside the others. */
    get expiryOffered(): boolean {
        return !!this.facts?.canChange && this.status === 'ON' && this.facts.oldVersionExpiry === 'KEPT_UNTIL_DELETED';
    }

    /** A bucket that keeps, or once kept, versions has a history to measure. */
    get historyShown(): boolean {
        return this.status === 'ON' || this.status === 'SUSPENDED';
    }

    get needsAttention(): boolean {
        return historyNeedsAttention(this.history);
    }

    /** The confirmation of the change asked for. */
    get confirm(): { title: string; text: string; label: string } {
        return CONFIRMATIONS[this.asking ?? 'expire'];
    }

    ngOnChanges(): void {
        this.walk?.stop.next();
        this.walk = null;
        this.measuring = false;
        this.history = undefined;
        this.historyProblem = null;
        const connection = this.connection;
        this.scope = connection && this.bucket
            // The bucket picker's rule: an account connection is owned only when it says so.
            ? { ...scopeFor(connection, this.bucket), ownsConnection: connection.type === ConnectionTypeEnum.cloud
                ? connection.owned === true : connection.owned !== false }
            : null;
        this.asking = null;
        this.problem = null;
        this.read();
        this.readStoredHistory();
    }

    private readStoredHistory(): void {
        const connection = this.connection;
        const bucket = this.bucket;
        if (!connection || !bucket) { return; }
        const generation = ++this.historyGeneration;
        void this.results.getHistory(connection.connectionId, bucket).then(history => {
            if (generation !== this.historyGeneration) { return; }
            this.history = history;
            this.changeDetector.markForCheck();
        });
    }

    ngOnDestroy(): void {
        this.subscription?.unsubscribe();
        // Stopped, not dropped: the chunk in flight is stored, as the size card's is.
        this.walk?.stop.next();
    }

    /** Walks the history from where the stored reading stopped, or from the start once it is complete. */
    measureHistory(): void {
        const connection = this.connection;
        const bucket = this.bucket;
        if (!connection || !bucket || this.walk) { return; }
        this.historyGeneration++;
        this.measuring = true;
        this.historyProblem = null;
        const stop = new Subject<void>();
        const walk = { stop, sub: new Subscription() };
        this.walk = walk;
        const expiryRule = this.facts?.oldVersionExpiry === 'EXPIRES';
        // A walk stopped by a change of bucket ends after the next one starts: only the card's own walk clears it.
        const ended = () => {
            if (this.walk !== walk) { return; }
            this.walk = null;
            this.measuring = false;
            this.changeDetector.markForCheck();
        };
        walk.sub = this.maintenance.measureHistory(connection, bucket, expiryRule, this.history, stop).subscribe({
            next: history => {
                if (this.bucket === bucket && this.connection?.connectionId === connection.connectionId) {
                    this.history = history;
                    this.changeDetector.markForCheck();
                }
            },
            error: (error: unknown) => {
                if (this.bucket === bucket) { this.historyProblem = historyFailureMessage(error); }
                ended();
            },
            complete: ended,
        });
    }

    stopHistory(): void {
        this.walk?.stop.next();
    }

    ask(change: 'on' | 'suspend' | 'expire'): void {
        this.problem = null;
        this.days = DEFAULT_OLD_VERSION_DAYS;
        this.asking = change;
    }

    /** Sends the confirmed change, then reads the bucket again: the backend says what it now is. */
    apply(): void {
        const scope = this.scope;
        if (!scope || !this.asking || this.changing) { return; }
        this.changing = true;
        const asked = this.asking;
        // On a bucket already on, the server only adds the rule: nothing is turned on twice.
        const change$ = asked === 'suspend'
            ? this.requests.suspend(scope.connectionId, scope.rootId)
            : this.requests.turnOn(scope.connectionId, scope.rootId, this.days);
        change$.subscribe({
            next: change => {
                this.changing = false;
                this.asking = null;
                const expires = change?.oldVersionExpiry === 'EXPIRES';
                if (asked === 'expire' && !expires) {
                    // A 200 can still carry a rule the provider refused or does not offer.
                    this.problem = expiryFailureMessage(change?.oldVersionExpiry, change?.provider?.message);
                }
                if (asked === 'expire' && expires && this.history) {
                    const measured = this.history;
                    this.history = { ...measured, expiryRule: true };
                    void this.maintenance.noteExpiryRule(scope.connectionId, scope.rootId, measured);
                }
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
