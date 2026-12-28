import { ChangeDetectionStrategy, Component, EventEmitter, inject, Input, Output } from '@angular/core';
import { LoadProblem, retryable } from '../../common/load-problem';
import { FederatedSignIn } from '../../../../service/federated-sign-in';
import { formatBytes } from '../../common/format-bytes';

/** A file this visit added to an Upload only folder: all the person may ever see of it. */
export interface SentFile {
    name: string;
    size?: number;
    lastModified?: string;
}

/**
 * What a listing shows when it has no rows: still loading, failed, empty, or nothing open.
 * Both explorer views render this one, so a failure can never read as an empty folder in
 * one of them and the empty state offers the same way to fill it in both.
 *
 * A failure stays here rather than in a toast: it belongs to the place on screen, it says
 * what to do, and Try again is the view's own refresh.
 */
@Component({
    selector: 'app-listing-status',
    templateUrl: './listing-status.component.html',
    styleUrls: ['./listing-status.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class ListingStatusComponent {
    /** Prefixes every test id, so each view keeps the ids its specs already use. */
    @Input() testIdPrefix = 'listing';
    @Input() loading = false;
    @Input() problem: LoadProblem | null = null;
    /** False while no bucket (or other root) is open: there is nothing to be empty. */
    @Input() hasRoot = true;
    /** Where a connection has no buckets at all, how to create its first one. */
    @Input() createFirstBucket?: () => void;
    @Input() canUpload = false;
    /** Set where the connector never writes (`connectorNeverWrites`: Zoom, Webex, GitHub). Files can
     *  still arrive at the source, as a recording finishes processing, so the empty state offers
     *  only Refresh and gives no reason. */
    @Input() neverWritten = false;
    /** Shared as Upload only: files can be added here but none are shown, so it is never "empty". */
    @Input() writeOnly = false;
    /** In an Upload only folder, what this visit added, which is all the person can be shown. */
    @Input() sent: readonly SentFile[] = [];
    /** The folder's name, for the Upload only title. */
    @Input() placeName = '';
    /** Who shared the folder, for the Upload only text; absent, "the owner". */
    @Input() ownerEmail?: string;
    /** Why writing is withheld here; shown in place of the upload offer. */
    @Input() readOnlyReason = '';
    /** Off on a phone, where there is nothing to drag from. */
    @Input() dropHint = true;
    /** Where the keys could not list the roots, how to open one by its name. */
    @Input() openByName?: (name: string) => void;
    /** Where editing the connection is the fix, how to open its edit dialog. */
    @Input() editConnection?: () => void;

    /** Sign in again, where the provider sign-in of a federated connection expired. */
    readonly federatedSignIn = inject(FederatedSignIn);

    rootName = '';

    @Input() set suggestedName(name: string | undefined) {
        if (name && !this.rootName) {
            this.rootName = name;
        }
    }

    @Output() retry = new EventEmitter<void>();
    @Output() upload = new EventEmitter<void>();

    /** "24 kB · 2:08 PM": what is known of a sent file. */
    sentMeta(file: SentFile): string {
        return [file.size !== undefined ? formatBytes(file.size) : '', this.sentTime(file)].filter(Boolean).join(' · ');
    }

    /** When it landed, as a time of day: the list lasts only this visit. */
    private sentTime(file: SentFile): string {
        return file.lastModified
            ? new Date(file.lastModified).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    }

    get offersUpload(): boolean { return this.canUpload && !this.neverWritten; }

    get canRetry(): boolean {
        return retryable(this.problem!);
    }

    open(): void {
        this.openByName?.(this.rootName.trim());
    }

    testId(name: string): string {
        return `${this.testIdPrefix}-${name}`;
    }
}
