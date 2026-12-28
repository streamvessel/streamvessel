import { Component, DestroyRef, Input, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, catchError, map, of, switchMap, tap } from 'rxjs';
import { ConnectionScope } from '../common/connection-scope';
import { ExplorerItem } from '../common/explorer-item';
import { ConnectorRegistry } from '../connectors/connector-registry.service';
import { ClipboardService } from '../../../service/clipboard.service';
import { summarizeError } from '../../../service/app-messages.service';
import { DEFAULT_PRESIGN_SECONDS, PRESIGN_DURATIONS } from './presign-durations';

/**
 * Pre-signed link for one file. One request, so unlike the several-files panel it signs as soon
 * as it opens, and again whenever the expiry changes.
 */
@Component({
    selector: 'app-presigned-link-panel',
    templateUrl: './presigned-link-panel.component.html',
    styleUrls: ['./presigned-panels.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class PresignedLinkPanelComponent implements OnInit {
    private readonly connectors = inject(ConnectorRegistry);
    private readonly clipboard = inject(ClipboardService);
    private readonly destroyRef = inject(DestroyRef);

    @Input({ required: true }) storageDescriptor!: ConnectionScope;
    @Input({ required: true }) item!: ExplorerItem;
    /** Whether a public link is on offer here, which is the way to a link that can be stopped. */
    @Input() publicAlternative = false;

    readonly durations = PRESIGN_DURATIONS;
    seconds = DEFAULT_PRESIGN_SECONDS;
    link = '';
    error = '';
    generating = false;

    private readonly requests = new Subject<number>();

    ngOnInit(): void {
        this.requests.pipe(
            tap(() => { this.generating = true; this.error = ''; this.link = ''; }),
            switchMap(seconds => this.connectors.for(this.storageDescriptor)
                .share(this.storageDescriptor, this.item.id, seconds).pipe(
                    map(({ presignedLink }) => ({ link: presignedLink, error: '' })),
                    catchError(err => of({ link: '', error: summarizeError(err, 'The link could not be signed') })),
                )),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(({ link, error }) => {
            this.generating = false;
            this.link = link;
            this.error = error;
        });
        this.requests.next(this.seconds);
    }

    onDurationChange(seconds: number): void {
        this.seconds = seconds;
        this.requests.next(seconds);
    }

    copy(): void {
        if (!this.link) { return; }
        void this.clipboard.copy(this.link, 'Link copied');
    }
}
