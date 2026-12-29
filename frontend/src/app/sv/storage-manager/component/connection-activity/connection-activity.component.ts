import { ChangeDetectionStrategy, ChangeDetectorRef, Component, NgZone, OnDestroy, OnInit } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { Subscription } from 'rxjs';
import { summarizeError } from '../../../../service/app-messages.service';
import { absoluteTime, dayStarts, relativeTime, timeOfDay } from '../../../common/service/mcp/audit-log-time';
import { ConnectionActivityService } from '../../connectors/s3/backend/connection-activity.service';
import { ConnectionActivityEntry } from '../../service/dto/connection-activity';
import {
    activityDetail, activityDetailTitle, activitySentence, actorDetail, actorLabel, channelLabel, outcomeTag,
} from './connection-activity-wording';

/** The connection whose activity the dialog lists. */
export interface ConnectionActivityData {
    connectionId: string;
    connectionName: string;
}

/** 'unavailable': a 404, from a server without the route or a connection that is not the user's. */
type LoadState = 'loading' | 'ready' | 'error' | 'unavailable';

/** One row as the list draws it, worded once when its page lands. */
export interface ActivityRow {
    entry: ConnectionActivityEntry;
    actor: string;
    /** The recipient's account is gone, so no name or email is left. */
    actorGone: boolean;
    actorDetail: string;
    channel: string;
    sentence: string;
    detail: string;
    detailTitle: string;
    outcome: ReturnType<typeof outcomeTag>;
    time: string;
    fullTime: string;
    /** How long ago, as of the last tick: the one part that moves with the clock. */
    ago: string;
}

export function activityRow(entry: ConnectionActivityEntry, now = new Date()): ActivityRow {
    return {
        entry,
        time: timeOfDay(entry.at, 'local'),
        fullTime: absoluteTime(entry.at, 'local'),
        ago: relativeTime(entry.at, now),
        actor: actorLabel(entry),
        actorGone: entry.actorKind === 'RECIPIENT' && !entry.actorName && !entry.actorEmail,
        actorDetail: actorDetail(entry),
        channel: channelLabel(entry),
        sentence: activitySentence(entry),
        detail: activityDetail(entry),
        detailTitle: activityDetailTitle(entry),
        outcome: outcomeTag(entry),
    };
}

/** One connection's activity, newest first, a page at a time (the server's `GET /api/s3/activity`). */
@Component({
    selector: 'app-connection-activity',
    templateUrl: './connection-activity.component.html',
    styleUrls: ['./connection-activity.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class ConnectionActivityComponent implements OnInit, OnDestroy {

    readonly skeletonRows = [0, 1, 2, 3, 4, 5];
    readonly connectionId: string;

    state: LoadState = 'loading';
    errorText = '';
    rows: ActivityRow[] = [];
    nextBefore: number | null = null;
    loadingMore = false;
    loadMoreFailed = false;
    now = new Date();
    /** Read by a live region that is always on the page. */
    announcement = '';

    private headings = new Map<ActivityRow, string>();
    private pageSub?: Subscription;
    private moreSub?: Subscription;
    private timer?: ReturnType<typeof setInterval>;

    constructor(config: DynamicDialogConfig<ConnectionActivityData>,
                private api: ConnectionActivityService,
                private zone: NgZone,
                private cdr: ChangeDetectorRef) {
        this.connectionId = config.data.connectionId;
    }

    ngOnInit(): void {
        this.reload();
        // Relative times move with the clock; the timer runs outside the zone.
        this.zone.runOutsideAngular(() => {
            this.timer = setInterval(() => this.zone.run(() => {
                this.now = new Date();
                for (const row of this.rows) {
                    row.ago = relativeTime(row.entry.at, this.now);
                }
                this.indexDays();
                this.cdr.markForCheck();
            }), 60_000);
        });
    }

    ngOnDestroy(): void {
        this.pageSub?.unsubscribe();
        this.moreSub?.unsubscribe();
        clearInterval(this.timer);
    }

    /** Reads the newest page, dropping anything still on its way. */
    reload(): void {
        this.pageSub?.unsubscribe();
        this.moreSub?.unsubscribe();
        this.loadingMore = false;
        this.loadMoreFailed = false;
        this.state = 'loading';
        this.now = new Date();
        this.pageSub = this.api.page(this.connectionId).subscribe({
            next: page => {
                this.rows = page.entries.map(entry => activityRow(entry, this.now));
                this.nextBefore = page.nextBefore;
                this.state = 'ready';
                this.indexDays();
                this.announce(this.rows.length
                    ? `Showing ${this.rows.length}${page.nextBefore !== null ? ' or more' : ''} entries.`
                    : 'Nothing has happened on this connection yet.');
            },
            error: error => this.failed(error),
        });
    }

    /** The end of the list scrolled near: read on, unless the last read failed (Try again does). */
    nearEnd(): void {
        if (this.loadMoreFailed) return;
        this.loadMore();
    }

    loadMore(): void {
        if (this.nextBefore === null || this.loadingMore) return;
        this.loadingMore = true;
        this.loadMoreFailed = false;
        this.moreSub = this.api.page(this.connectionId, this.nextBefore).subscribe({
            next: page => {
                this.rows = [...this.rows, ...page.entries.map(entry => activityRow(entry, this.now))];
                this.nextBefore = page.nextBefore;
                this.loadingMore = false;
                this.indexDays();
                this.announce(`Loaded ${page.entries.length} more entries.`);
            },
            error: () => {
                this.loadingMore = false;
                this.loadMoreFailed = true;
                this.announce("Couldn't load more entries.");
            },
        });
    }

    dayStart(row: ActivityRow): string | undefined {
        return this.headings.get(row);
    }

    asRow(row: ActivityRow): ActivityRow {
        return row;
    }

    private failed(error: unknown): void {
        if (error instanceof HttpErrorResponse && error.status === 404) {
            this.state = 'unavailable';
            return;
        }
        this.state = 'error';
        this.errorText = summarizeError(error, 'The activity could not be loaded');
        this.announce(this.errorText);
    }

    private indexDays(): void {
        this.headings = dayStarts(this.rows, row => row.entry.at, 'local', this.now);
    }

    private announce(text: string): void {
        // Cleared first, so the same words twice in a row are announced twice.
        this.announcement = '';
        setTimeout(() => {
            this.announcement = text;
            this.cdr.markForCheck();
        });
    }
}
