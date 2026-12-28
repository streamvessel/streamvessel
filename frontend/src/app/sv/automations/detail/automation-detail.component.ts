import { Component, DestroyRef, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Observable, Subscription, catchError, of } from 'rxjs';
import { MessageService } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { TooltipModule } from 'primeng/tooltip';
import { SelectButtonModule } from 'primeng/selectbutton';
import { ProgressSpinnerModule } from 'primeng/progressspinner';
import { DynamicDialogModule } from 'primeng/dynamicdialog';
import { provideDialogService } from '../../../service/app-dialog.service';
import { formatBytes } from '../../storage-manager/common/format-bytes';
import { ActivityEntry, Automation, Delivery, intervalText } from '../automation';
import { AutomationApiService } from '../automation-api.service';
import { AutomationDialogService } from '../automation-dialog.service';
import { testResultText } from '../automation-errors';
import {
    activityText, actorText, ago, answerText, inTime, isRunning, originOf, Origin, statusLabel, statusSeverity
} from '../automation-wording';

@Component({
    selector: 'app-automation-detail',
    imports: [DatePipe, FormsModule, RouterLink, ButtonModule, TableModule, TagModule, TooltipModule,
        SelectButtonModule, ProgressSpinnerModule, DynamicDialogModule],
    providers: [provideDialogService(), AutomationDialogService],
    templateUrl: './automation-detail.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['../automations.scss', './automation-detail.component.scss']
})
export class AutomationDetailComponent implements OnInit {

    automation: Automation | null = null;
    loading = true;
    notFound = false;
    loadError = false;
    deliveries: Delivery[] = [];
    deliveriesFailed = false;
    failedOnly = false;
    activity: ActivityEntry[] = [];
    testing = false;

    readonly deliveryFilters = [{ label: 'All', value: false }, { label: 'Failed', value: true }];
    readonly intervalText = intervalText;
    readonly statusLabel = statusLabel;
    readonly statusSeverity = statusSeverity;
    readonly activityText = activityText;
    readonly actorText = actorText;
    readonly ago = ago;
    readonly inTime = inTime;
    readonly formatBytes = formatBytes;

    private id = '';
    private readonly destroyRef = inject(DestroyRef);
    /** Kept so a newer request cancels the older one (e.g. when switching automation or filter). */
    private getSub?: Subscription;
    private deliveriesSub?: Subscription;
    private activitySub?: Subscription;

    constructor(private route: ActivatedRoute,
                private router: Router,
                private api: AutomationApiService,
                private dialogs: AutomationDialogService,
                private toasts: MessageService) {
    }

    ngOnInit(): void {
        this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(params => {
            this.id = params.get('id') ?? '';
            this.automation = null;
            this.load();
        });
    }

    get origin(): Origin | null { return this.automation && originOf(this.automation); }
    get managed(): boolean { return this.automation?.kind === 'managed'; }
    get editorUrl(): string | null { return this.automation?.managedRef?.editorUrl ?? null; }
    get running(): boolean { return !!this.automation && isRunning(this.automation.status); }

    get nextAttempt(): string | null {
        const next = this.deliveries.filter(d => d.status === 'pending' && d.nextAttemptAt)
            .map(d => d.nextAttemptAt!).sort()[0];
        return next ?? null;
    }

    load(): void {
        this.loading = true;
        this.loadError = false;
        this.notFound = false;
        this.loadDeliveries();
        this.reloadActivity();
        this.getSub?.unsubscribe();
        this.getSub = this.api.get(this.id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: a => {
                this.automation = a;
                this.loading = false;
            },
            error: error => {
                this.loading = false;
                if (error?.status === 404) this.notFound = true; else this.loadError = true;
            }
        });
    }

    loadDeliveries(): void {
        this.deliveriesSub?.unsubscribe();
        this.deliveriesSub = this.api.deliveries(this.id, this.failedOnly).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: response => { this.deliveries = response.items; this.deliveriesFailed = false; },
            error: () => this.deliveriesFailed = true
        });
    }

    /** Typed alias for `let-` row variables, which PrimeNG types as `any`. */
    asDelivery(delivery: Delivery): Delivery { return delivery; }
    asEntry(entry: ActivityEntry): ActivityEntry { return entry; }

    answer(d: Delivery): string {
        return answerText(d.statusCode, d.durationMs, d.reason);
    }

    answerSeverity(d: Delivery): 'success' | 'danger' | 'warn' {
        if (d.statusCode == null) return 'warn';
        return d.statusCode >= 200 && d.statusCode < 300 ? 'success' : 'danger';
    }

    nextText(d: Delivery): string {
        if (d.status === 'delivered') return 'Sent';
        if (d.status === 'dead') return "None. This file wasn't sent.";
        return d.nextAttemptAt ? (inTime(d.nextAttemptAt) ?? '') : 'Soon';
    }

    test(): void {
        const a = this.automation;
        if (!a || this.testing) return;
        this.testing = true;
        this.api.test(a.id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: result => {
                this.testing = false;
                this.toasts.add({ severity: result.delivered ? 'success' : 'warn', summary: testResultText(result), life: 6000 });
                this.loadDeliveries();
            },
            error: error => {
                this.testing = false;
                this.dialogs.reportError(error, "The test file couldn't be sent");
            }
        });
    }

    pause(): void {
        this.update(this.api.pause(this.id), "The automation couldn't be paused");
    }

    resume(): void {
        if (!this.automation) return;
        this.dialogs.resume(this.automation).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: a => a ? this.applyUpdate(a) : void this.router.navigate(['/automations']),
            error: error => { this.dialogs.reportError(error, "The automation couldn't be turned on"); this.load(); }
        });
    }

    edit(): void {
        if (this.automation) this.update(this.dialogs.openEdit(this.automation));
    }

    review(): void {
        if (!this.automation) return;
        this.dialogs.approve(this.automation).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(outcome =>
            outcome === 'deleted' ? void this.router.navigate(['/automations']) : this.load());
    }

    delete(): void {
        if (!this.automation) return;
        this.dialogs.delete(this.automation).pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(() => void this.router.navigate(['/automations']));
    }

    showSecret(): void {
        if (this.automation) this.after(this.dialogs.showSecret(this.automation));
    }

    rotateSecret(): void {
        if (this.automation) this.after(this.dialogs.rotateSecret(this.automation), true);
    }

    useOwnSecret(): void {
        if (this.automation) this.after(this.dialogs.useOwnSecret(this.automation), true);
    }

    showHeader(): void {
        if (this.automation) this.after(this.dialogs.showHeader(this.automation));
    }

    private update(call: Observable<Automation>, header?: string): void {
        call.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: a => this.applyUpdate(a),
            error: error => { if (header) this.dialogs.reportError(error, header); this.load(); }
        });
    }

    private applyUpdate(a: Automation): void {
        this.automation = a;
        this.reloadActivity();
    }

    /** A reveal only adds an activity row; a secret change also needs the automation reloaded. */
    private after(call: Observable<unknown>, secretChanged = false): void {
        call.pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({ complete: () => secretChanged ? this.load() : this.reloadActivity() });
    }

    private reloadActivity(): void {
        this.activitySub?.unsubscribe();
        this.activitySub = this.api.activity(this.id).pipe(catchError(() => of({ items: [] })), takeUntilDestroyed(this.destroyRef))
            .subscribe(response => this.activity = response.items);
    }
}
