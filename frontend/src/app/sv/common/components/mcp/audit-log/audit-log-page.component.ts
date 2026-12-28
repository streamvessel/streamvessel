import {
    ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, ElementRef, NgZone, OnInit, inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { Subject, Subscription, catchError, debounceTime, forkJoin, of, take } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { ChipModule } from 'primeng/chip';
import { DatePickerModule } from 'primeng/datepicker';
import { IconFieldModule } from 'primeng/iconfield';
import { InputIconModule } from 'primeng/inputicon';
import { InputTextModule } from 'primeng/inputtext';
import { MessageModule } from 'primeng/message';
import { MultiSelectModule } from 'primeng/multiselect';
import { ProgressSpinnerModule } from 'primeng/progressspinner';
import { SelectModule } from 'primeng/select';
import { SelectButtonModule } from 'primeng/selectbutton';
import { SkeletonModule } from 'primeng/skeleton';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { TooltipModule } from 'primeng/tooltip';
import { AuthService } from '../../../../../service/auth.service';
import { AppMessagesService, summarizeError } from '../../../../../service/app-messages.service';
import { KeyValueStorage } from '../../../../../service/runtime/key-value-storage';
import { tabStorage } from '../../../../../service/tab-storage';
import { AuditLogEntry, AuditLogQuery } from '../../../service/dto/AuditLog';
import { McpToken, isOAuthConnection, isAppToken } from '../../../service/dto/McpToken';
import { AuditLogService } from '../../../service/mcp/audit-log.service';
import { NearViewportDirective } from './near-viewport.directive';
import { McpSettingsService } from '../../../service/mcp/mcp-settings.service';
import { McpTokenService } from '../../../service/mcp/mcp-token.service';
import {
    AuditLogFilter, FilterChip, MADE_ON_WEB, OUTCOMES, TIME_PRESETS, WITHOUT_TOKEN, actionLabel, appName, chipsOf,
    exportFilename, formatDay, outcomeOption, parseDay, parseStoredFilter, toQuery, withoutChip, withoutNarrowing,
} from '../../../service/mcp/audit-log-filter';
import {
    TimeZoneChoice, absoluteTime, dayHeading, dayKey, durationLabel, relativeTime, timeOfDay,
} from '../../../service/mcp/audit-log-time';
import { S3BackendConnectionService } from '../../../../storage-manager/connectors/s3/backend/s3-backend-connection.service';
import { FolderOpener } from '../../../../storage-manager/service/folder-opener.service';
import { AuditLogDetailsComponent, AuditLogQuickFilter } from './audit-log-details.component';

/** Where the reader's filter is kept for the tab; never the URL, which GA4 reports. */
export const FILTER_STORAGE_KEY = 'activity_log_filter';
/** Local or UTC times, kept across visits. */
export const TIME_ZONE_STORAGE_KEY = 'activity_log_time_zone';

type LoadState = 'loading' | 'ready' | 'error' | 'unavailable';

interface TokenOption { label: string; value: string; revoked: boolean; }
interface TokenGroup { label: string; items: TokenOption[]; }

/** The account's activity log, newest first, filterable and downloadable as CSV (the server's `/api/mcp/audit-log`). */
@Component({
    selector: 'app-audit-log-page',
    imports: [
        FormsModule, RouterLink, ButtonModule, ChipModule, DatePickerModule, IconFieldModule, InputIconModule,
        InputTextModule, MessageModule, MultiSelectModule, ProgressSpinnerModule, SelectModule,
        SelectButtonModule, SkeletonModule, TableModule, TagModule, TooltipModule, AuditLogDetailsComponent,
        NearViewportDirective,
    ],
    providers: [FolderOpener],
    templateUrl: './audit-log-page.component.html',
    styleUrls: ['./audit-log-page.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
})
export class AuditLogPageComponent implements OnInit {
    private readonly api = inject(AuditLogService);
    private readonly settings = inject(McpSettingsService);
    private readonly tokenService = inject(McpTokenService);
    private readonly connectionService = inject(S3BackendConnectionService);
    private readonly folderOpener = inject(FolderOpener);
    private readonly messages = inject(AppMessagesService);
    private readonly storage = inject(KeyValueStorage);
    private readonly auth = inject(AuthService);
    private readonly zone = inject(NgZone);
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly destroyRef = inject(DestroyRef);
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

    readonly timePresets = TIME_PRESETS;
    readonly outcomeOptions = OUTCOMES;
    readonly zoneOptions: { label: string; value: TimeZoneChoice }[] = [
        { label: 'Local', value: 'local' },
        { label: 'UTC', value: 'utc' },
    ];
    readonly skeletonRows = Array.from({ length: 8 }, (_, index) => index);

    signedIn: boolean | null = null;
    filter: AuditLogFilter = parseStoredFilter(tabStorage.get(FILTER_STORAGE_KEY));
    /** The search box's text, applied to the filter after a pause in typing. */
    searchText = this.filter.search;
    customRange: Date[] | null = this.rangeOf(this.filter);
    timeZone: TimeZoneChoice = 'local';
    now = new Date();
    /** Today on the clock shown: the last day a custom range can pick. */
    today = todayOn('local');

    state: LoadState = 'loading';
    errorText = '';
    rows: AuditLogEntry[] = [];
    nextCursor: string | null = null;
    loadingMore = false;
    loadMoreFailed = false;
    exporting = false;
    /** Whether new calls are being recorded; null until known. */
    recording: boolean | null = null;
    expanded: Record<string, boolean> = {};
    filtersOpen = false;
    /** Read by a live region that is always on the page. */
    announcement = '';

    actionOptions: { label: string; value: string }[] = [];
    tokenGroups: TokenGroup[] = [];
    connectionOptions: { label: string; value: string }[] = [];
    chips: FilterChip[] = [];
    private tokenNames: Record<string, string> = {};
    private connectionNames: Record<string, string> = {};
    /** Row ids that open a new day, with the day's heading. */
    private dayStarts = new Map<string, string>();

    /** The query the rows on screen came from. Load more and the download reuse it, because a
     *  preset's start moves with the clock. */
    private shownQuery: AuditLogQuery | null = null;
    private readonly search$ = new Subject<string>();
    private pageSub?: Subscription;
    private moreSub?: Subscription;
    private actionsSub?: Subscription;

    ngOnInit(): void {
        this.refreshChips();
        this.auth.signedIn$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(signedIn => {
            const wasSignedIn = this.signedIn;
            this.signedIn = signedIn;
            if (signedIn && !wasSignedIn) this.start();
        });
        // Compared with the filter, not the last text typed: a chip or Clear filters can empty the
        // search elsewhere, and retyping the same text must still apply.
        this.search$.pipe(debounceTime(300), takeUntilDestroyed(this.destroyRef)).subscribe(text => {
            if (text !== this.filter.search) this.applyFilter({ ...this.filter, search: text });
        });
        void this.storage.get<TimeZoneChoice>(TIME_ZONE_STORAGE_KEY).then(stored => {
            if ((stored === 'utc' || stored === 'local') && stored !== this.timeZone) {
                this.setTimeZone(stored, false);
                this.cdr.markForCheck();
            }
        });
        this.tickEveryMinute();
    }

    signIn(): void {
        this.auth.login('/activity-log', 'mcp');
    }

    // --- loading ---

    /** Reads the first page again, and the actions the range now holds. */
    refresh(): void {
        this.loadActions();
        this.reload();
    }

    /** Reads the first page for the current filter, dropping anything still on its way. */
    reload(): void {
        this.pageSub?.unsubscribe();
        this.moreSub?.unsubscribe();
        this.loadingMore = false;
        this.loadMoreFailed = false;
        this.state = 'loading';
        this.tick();
        const query = this.query();
        this.shownQuery = query;
        this.pageSub = this.api.page(query).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: page => {
                this.rows = page.items;
                this.nextCursor = page.nextCursor;
                this.expanded = {};
                this.state = 'ready';
                this.indexDays();
                this.announce(page.items.length
                    ? `Showing ${page.items.length}${page.nextCursor ? ' or more' : ''} entries.`
                    : 'No activity matches.');
            },
            error: error => this.failed(error),
        });
    }

    /** The end of the list scrolled near: read on, unless the last read failed (Try again does). */
    nearEnd(): void {
        if (this.loadMoreFailed) return;
        this.loadMore(false);
    }

    /** Reads the next page. Focus moves to the first new row if Load more was pressed or has focus;
     *  otherwise it stays put, so scrolling never jumps the page. */
    loadMore(moveFocus = true): void {
        if (!this.nextCursor || this.loadingMore) return;
        this.loadingMore = true;
        this.loadMoreFailed = false;
        const firstNew = this.rows.length;
        this.moreSub = this.api.page(this.shownQuery ?? this.query(), this.nextCursor)
            .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: page => {
                this.rows = [...this.rows, ...page.items];
                this.nextCursor = page.nextCursor;
                this.loadingMore = false;
                this.indexDays();
                this.announce(`Loaded ${page.items.length} more entries.`);
                if (moveFocus || this.loadMoreHasFocus()) this.focusRow(firstNew);
            },
            error: () => {
                this.loadingMore = false;
                this.loadMoreFailed = true;
                this.announce("Couldn't load more entries.");
            },
        });
    }

    private start(): void {
        this.loadNames();
        this.loadActions();
        this.settings.get().pipe(take(1), catchError(() => of(null)), takeUntilDestroyed(this.destroyRef))
            .subscribe(settings => this.recording = settings ? settings.auditLogEnabled : null);
        this.reload();
    }

    private failed(error: unknown): void {
        if (error instanceof HttpErrorResponse && error.status === 404) {
            this.state = 'unavailable';
            return;
        }
        this.state = 'error';
        this.errorText = summarizeError(error, 'Your activity log could not be loaded');
        this.announce(this.errorText);
    }

    /** Token and connection names for the filters and chips. Either failing leaves its filter empty. */
    private loadNames(): void {
        forkJoin({
            tokens: this.tokenService.list().pipe(catchError(() => of([] as McpToken[]))),
            connections: this.connectionService.getConnections(true).pipe(catchError(() => of([]))),
        }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(({ tokens, connections }) => {
            this.tokenNames = Object.fromEntries(tokens.map(token => [token.id, token.name]));
            this.tokenGroups = tokenGroups(tokens);
            this.connectionNames = Object.fromEntries(connections.map(c => [c.connectionId, c.connectionName]));
            this.connectionOptions = connections
                .map(c => ({ label: c.connectionName, value: c.connectionId }))
                .sort((a, b) => a.label.localeCompare(b.label));
            this.refreshChips();
        });
    }

    /** The actions recorded in the range; the ones already chosen stay offered. */
    private loadActions(): void {
        this.actionsSub?.unsubscribe();
        const query = this.query();
        this.actionsSub = this.api.actions({ from: query.from, to: query.to })
            .pipe(catchError(() => of([] as string[])), takeUntilDestroyed(this.destroyRef))
            .subscribe(actions => {
                const all = [...new Set([...actions, ...this.filter.actions])].sort();
                this.actionOptions = all.map(action => ({ label: actionLabel(action), value: action }));
            });
    }

    private query(): AuditLogQuery {
        return toQuery(this.filter, new Date(), this.timeZone);
    }

    // --- filters ---

    get isCustomRange(): boolean {
        return this.filter.preset === 'custom';
    }

    onPreset(preset: AuditLogFilter['preset']): void {
        if (preset === 'custom' && !this.filter.customFrom) {
            const today = this.today;
            const weekAgo = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6);
            this.customRange = [weekAgo, today];
            this.applyFilter({ ...this.filter, preset, customFrom: formatDay(weekAgo), customTo: formatDay(today) }, true);
            return;
        }
        this.applyFilter({ ...this.filter, preset }, true);
    }

    /** The range picker reports each click; the second date completes the range. */
    onCustomRange(range: Date[] | null): void {
        const [start, end] = range ?? [];
        if (!start || !end) return;
        this.applyFilter({ ...this.filter, customFrom: formatDay(start), customTo: formatDay(end) }, true);
    }

    onOutcomes(outcomes: AuditLogFilter['outcomes']): void {
        this.applyFilter({ ...this.filter, outcomes });
    }

    onActions(actions: string[]): void {
        this.applyFilter({ ...this.filter, actions });
    }

    onTokens(tokenIds: string[]): void {
        this.applyFilter({ ...this.filter, tokenIds });
    }

    onConnections(connectionIds: string[]): void {
        this.applyFilter({ ...this.filter, connectionIds });
    }

    onSearchInput(text: string): void {
        this.search$.next(text);
    }

    clearSearch(): void {
        this.dropSearchText();
        this.applyFilter({ ...this.filter, search: '' });
    }

    removeChip(chip: FilterChip): void {
        if (chip.kind === 'search') this.dropSearchText();
        this.applyFilter(withoutChip(this.filter, chip));
    }

    clearFilters(): void {
        this.dropSearchText();
        this.applyFilter(withoutNarrowing(this.filter));
    }

    /** Empties the box and drops a search still waiting for the pause in typing. */
    private dropSearchText(): void {
        this.searchText = '';
        this.search$.next('');
    }

    /** From a row's details: show only rows with this value, keeping the other kinds of filter. */
    narrowTo(quick: AuditLogQuickFilter): void {
        switch (quick.kind) {
            case 'action': this.applyFilter({ ...this.filter, actions: [quick.value] }); break;
            case 'token': this.applyFilter({ ...this.filter, tokenIds: [quick.value] }); break;
            case 'connection': this.applyFilter({ ...this.filter, connectionIds: [quick.value] }); break;
            case 'bucket': this.applyFilter({ ...this.filter, bucket: quick.value }); break;
        }
    }

    private applyFilter(filter: AuditLogFilter, rangeChanged = false): void {
        this.filter = filter;
        this.customRange = this.rangeOf(filter);
        tabStorage.set(FILTER_STORAGE_KEY, JSON.stringify(filter));
        this.refreshChips();
        if (!this.signedIn) return;
        if (rangeChanged) this.loadActions();
        this.reload();
    }

    private refreshChips(): void {
        this.chips = chipsOf(this.filter, { tokens: this.tokenNames, connections: this.connectionNames });
    }

    private rangeOf(filter: AuditLogFilter): Date[] | null {
        const from = parseDay(filter.customFrom);
        const to = parseDay(filter.customTo);
        return from && to ? [from, to] : null;
    }

    // --- rows ---

    asEntry(row: AuditLogEntry): AuditLogEntry {
        return row;
    }

    toggle(entry: AuditLogEntry): void {
        this.expanded = { ...this.expanded, [entry.id]: !this.expanded[entry.id] };
    }

    dayStart(entry: AuditLogEntry): string | undefined {
        return this.dayStarts.get(entry.id);
    }

    actionLabel(action: string): string {
        return actionLabel(action);
    }

    outcome(entry: AuditLogEntry) {
        return outcomeOption(entry.outcome);
    }

    time(entry: AuditLogEntry): string {
        return timeOfDay(entry.createdAt, this.timeZone);
    }

    fullTime(entry: AuditLogEntry): string {
        return absoluteTime(entry.createdAt, this.timeZone);
    }

    ago(entry: AuditLogEntry): string {
        return relativeTime(entry.createdAt, this.now);
    }

    duration(entry: AuditLogEntry): string {
        return durationLabel(entry.durationMs);
    }

    appName(entry: AuditLogEntry): string {
        return appName(entry);
    }

    location(entry: AuditLogEntry): string {
        if (!entry.bucket) return entry.objectKey ?? '';
        return entry.objectKey ? `${entry.bucket}/${entry.objectKey}` : `${entry.bucket}/`;
    }

    setTimeZone(zone: TimeZoneChoice, remember = true): void {
        this.timeZone = zone;
        this.today = todayOn(zone);
        if (remember) void this.storage.set(TIME_ZONE_STORAGE_KEY, zone);
        // A custom range's days are counted on the clock shown, so its bounds move with it.
        if (this.isCustomRange) {
            this.applyFilter(this.filter, true);
        } else {
            this.indexDays();
        }
    }

    private indexDays(): void {
        this.dayStarts = new Map();
        let previous = '';
        for (const row of this.rows) {
            const key = dayKey(row.createdAt, this.timeZone);
            if (key !== previous) this.dayStarts.set(row.id, dayHeading(row.createdAt, this.timeZone, this.now));
            previous = key;
        }
    }

    // --- actions ---

    openFolder(entry: AuditLogEntry): void {
        if (!entry.connectionId || !entry.bucket) return;
        const key = entry.objectKey ?? '';
        const folder = key.endsWith('/') ? key : key.slice(0, key.lastIndexOf('/') + 1);
        this.folderOpener.open(entry.connectionId, entry.bucket, folder, { includeShared: true })
            .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: result => {
                if (result === 'connectionGone') {
                    this.messages.showWarn('That connection is no longer available to you.');
                }
            },
            error: error => this.messages.showError(error, 'The folder could not be opened'),
        });
    }

    download(): void {
        if (this.exporting) return;
        this.exporting = true;
        const query = this.shownQuery ?? this.query();
        const filter = this.filter;
        this.api.export(query).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: ({ blob, truncated }) => {
                this.exporting = false;
                saveBlob(blob, exportFilename(filter, query, new Date()));
                if (truncated) {
                    this.messages.showWarn('Only the newest entries fit in one file. Pick a shorter range for the rest.', 8000);
                }
            },
            error: error => {
                this.exporting = false;
                if (error instanceof HttpErrorResponse && error.status === 429) {
                    this.messages.showWarn('A download is already being prepared. Try again in a moment.');
                    return;
                }
                this.messages.showError(error, 'The CSV could not be downloaded');
            },
        });
    }

    private announce(text: string): void {
        // Cleared first, so the same words twice in a row are announced twice.
        this.announcement = '';
        setTimeout(() => this.announcement = text);
    }

    private loadMoreHasFocus(): boolean {
        return !!document.activeElement?.classList.contains('audit-log-more');
    }

    private focusRow(index: number): void {
        setTimeout(() => {
            const toggles = this.host.nativeElement.querySelectorAll<HTMLButtonElement>('.audit-log-toggle');
            toggles[index]?.focus();
        });
    }

    private tick(): void {
        this.now = new Date();
        this.today = todayOn(this.timeZone);
    }

    /** Updates relative times once a minute; the timer runs outside the zone. */
    private tickEveryMinute(): void {
        this.zone.runOutsideAngular(() => {
            const timer = setInterval(() => this.zone.run(() => {
                this.tick();
                this.indexDays();
            }), 60_000);
            this.destroyRef.onDestroy(() => clearInterval(timer));
        });
    }
}

/** Apps that signed in, tokens the user made, and the rows made on the web, revoked ones marked. */
export function tokenGroups(tokens: McpToken[]): TokenGroup[] {
    const option = (token: McpToken): TokenOption => ({
        label: token.revokedAt ? `${token.name} (revoked)` : token.name, value: token.id, revoked: !!token.revokedAt,
    });
    const byName = (a: TokenOption, b: TokenOption) => a.label.localeCompare(b.label);
    const apps = tokens.filter(isOAuthConnection).map(option).sort(byName);
    const appTokens = tokens.filter(token => !isOAuthConnection(token) && isAppToken(token)).map(option).sort(byName);
    const personal = tokens.filter(token => !isOAuthConnection(token) && !isAppToken(token)).map(option).sort(byName);
    const groups: TokenGroup[] = [];
    if (apps.length) groups.push({ label: 'Connected apps', items: apps });
    if (personal.length) groups.push({ label: 'MCP tokens', items: personal });
    if (appTokens.length) groups.push({ label: 'App tokens', items: appTokens });
    groups.push({ label: 'Other', items: [{ label: MADE_ON_WEB, value: WITHOUT_TOKEN, revoked: false }] });
    return groups;
}

/** Today's calendar day on a clock, as a local date (what the date picker works in). */
function todayOn(zone: TimeZoneChoice, now = new Date()): Date {
    return zone === 'utc'
        ? new Date(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
        : new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** Saves a downloaded file through a temporary link: the same on web, extension and desktop. */
function saveBlob(blob: Blob, fileName: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.style.display = 'none';
    // In the document while clicked: some browsers ignore a click on a detached link.
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
