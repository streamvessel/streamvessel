import { Component, DestroyRef, Input, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { Subscription } from 'rxjs';
import { ConnectionScope } from '../common/connection-scope';
import { ExplorerItem } from '../common/explorer-item';
import { baseName } from '../common/file-types';
import { plural } from '../common/plural';
import { ConnectorRegistry } from '../connectors/connector-registry.service';
import { BatchPresignResult } from '../service/dto/BatchPresignResult';
import { LINK_DATE_FORMAT } from '../public-link/public-link-api.service';
import { ClipboardService } from '../../../service/clipboard.service';
import { DEFAULT_PRESIGN_SECONDS, PRESIGN_DURATIONS, expiresAt } from './presign-durations';
import { LINK_FORMATS, LinkFormat, formatLinks } from './link-formats';

/** The most files one run signs. Above it, a link to their folder is the way to share them. */
export const MAX_PRESIGN_FILES = 1000;

/** How many links show before "Show all": the point of the panel is Copy, not reading rows. */
const PREVIEW_ROWS = 5;

type RunState = 'idle' | 'running' | 'done';

/**
 * Pre-signed links for several files. Nothing is signed until the person asks, and changing the
 * expiry afterwards changes nothing until "Create links again".
 *
 * The run stays in the Angular zone, one pass per key. The template reads fields worked out per result, never getters that
 * filter 1000 rows on every pass.
 */
@Component({
    selector: 'app-presigned-links-panel',
    templateUrl: './presigned-links-panel.component.html',
    styleUrls: ['./presigned-panels.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class PresignedLinksPanelComponent implements OnInit {
    private readonly connectors = inject(ConnectorRegistry);
    private readonly clipboard = inject(ClipboardService);

    @Input({ required: true }) storageDescriptor!: ConnectionScope;
    @Input({ required: true }) items!: readonly ExplorerItem[];
    /** The folder all the files sit in, when a public link to it is on offer. */
    @Input() publicFolderName: string | null = null;

    readonly durations = PRESIGN_DURATIONS;
    readonly formats = LINK_FORMATS;
    readonly max = MAX_PRESIGN_FILES;
    readonly dateFormat = LINK_DATE_FORMAT;
    readonly plural = plural;

    seconds = DEFAULT_PRESIGN_SECONDS;
    state: RunState = 'idle';

    keys: string[] = [];
    skippedFolders = 0;
    signed: BatchPresignResult[] = [];
    failed: BatchPresignResult[] = [];
    shown: (BatchPresignResult & { name: string })[] = [];
    preview = '';
    failedSummary = '';
    /** What the links on screen were signed with; `seconds` is the picker's current value. */
    signedSeconds: number | null = null;
    signedUntil: Date | null = null;

    private _format: LinkFormat = 'plain';
    private _showAll = false;
    private run?: Subscription;

    constructor() {
        inject(DestroyRef).onDestroy(() => this.run?.unsubscribe());
    }

    get format(): LinkFormat { return this._format; }
    set format(format: LinkFormat) { this._format = format; this.refresh(); }

    get showAll(): boolean { return this._showAll; }
    set showAll(all: boolean) { this._showAll = all; this.refresh(); }

    ngOnInit(): void {
        this.keys = this.items.filter(i => !i.isFolder).map(i => i.id);
        this.skippedFolders = this.items.length - this.keys.length;
    }

    get tooMany(): boolean { return this.keys.length > MAX_PRESIGN_FILES; }
    get progress(): number { return this.keys.length ? Math.round(this.done / this.keys.length * 100) : 0; }
    get hiddenCount(): number { return this.signed.length - this.shown.length; }
    get expiryChanged(): boolean { return this.state === 'done' && this.signedSeconds !== this.seconds; }
    /** Files a Stop left unsigned. */
    get remaining(): number { return this.keys.length - this.done; }
    /** How many keys have been answered, signed or not. */
    get done(): number { return this.signed.length + this.failed.length; }

    /** Starting again replaces what is on screen. */
    start(): void {
        if (this.tooMany || this.keys.length === 0) { return; }
        this.signed = [];
        this.failed = [];
        this._showAll = false;
        this.signedSeconds = this.seconds;
        this.signedUntil = expiresAt(this.seconds);
        this.sign(this.keys);
    }

    /** Signs the files a Stop left out. */
    signRemaining(): void {
        const answered = new Set([...this.signed, ...this.failed].map(r => r.key));
        const keys = this.keys.filter(k => !answered.has(k));
        if (keys.length > 0) { this.sign(keys); }
    }

    retryFailed(): void {
        const keys = this.failed.map(r => r.key);
        if (keys.length === 0) { return; }
        this.failed = [];
        this.sign(keys);
    }

    stop(): void {
        this.run?.unsubscribe();
        this.run = undefined;
        this.finish();
    }

    copyAll(): void {
        void this.clipboard.copy(formatLinks(this.signed, this.format), `Copied ${plural(this.signed.length, 'link')}`);
    }

    copyOne(link: string): void {
        void this.clipboard.copy(link, 'Link copied');
    }

    /** Every run after the first keeps the first run's expiry, so all links on screen share one. */
    private sign(keys: string[]): void {
        this.run?.unsubscribe();
        this.state = 'running';
        this.run = this.connectors.for(this.storageDescriptor)
            .shareBatch(this.storageDescriptor, keys, this.signedSeconds ?? this.seconds)
            .subscribe({
                next: result => {
                    (result.presignedLink ? this.signed : this.failed).push(result);
                    this.endSooner(result);
                },
                error: () => this.finish(),
                complete: () => this.finish(),
            });
    }

    /** The date shown is the first any link ends on: a share or a SAS token can end one sooner than asked. */
    private endSooner({ expirationMinutes }: BatchPresignResult): void {
        if (!expirationMinutes) { return; }
        const end = expiresAt(expirationMinutes * 60);
        if (!this.signedUntil || end < this.signedUntil) { this.signedUntil = end; }
    }

    private finish(): void {
        this.state = 'done';
        this.refresh();
    }

    private refresh(): void {
        this.shown = (this._showAll ? this.signed : this.signed.slice(0, PREVIEW_ROWS))
            .map(r => ({ ...r, name: baseName(r.key) }));
        const sample = this.signed.slice(0, 2);
        const text = formatLinks(sample, this._format);
        this.preview = this.signed.length <= sample.length ? text
            : this._format === 'json' ? text.replace(/\n]$/, ',\n  …\n]') : `${text}\n…`;
        const names = this.failed.slice(0, 3).map(r => baseName(r.key));
        this.failedSummary = `${plural(this.failed.length, 'file')} couldn't be signed: ${names.join(', ')}`
            + (this.failed.length > names.length ? ` and ${this.failed.length - names.length} more` : '');
    }
}
