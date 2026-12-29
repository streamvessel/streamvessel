import { ChangeDetectionStrategy, Component, Input, OnChanges, SimpleChanges, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { Popover, PopoverModule } from 'primeng/popover';
import { ConnectionShare, UploadedFile } from '../../service/dto/connection-share';
import { ConnectionShareService } from '../../connectors/s3/backend/connection-share.service';
import { relativeTime } from '../../../common/service/mcp/audit-log-time';
import { fullDate } from '../../common/compact-date';
import { sizeLabel } from '../../common/format-bytes';

/**
 * An Upload only person's line in the owner's people list: when their last file arrived, and the
 * newest files, which open from it. The list is read when it opens, which is also when the backend
 * checks any upload the person's browser never confirmed.
 */
@Component({
    selector: 'app-share-uploads',
    standalone: true,
    imports: [CommonModule, ButtonModule, PopoverModule],
    templateUrl: './share-uploads.component.html',
    styleUrls: ['./share-uploads.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
})
export class ShareUploadsComponent implements OnChanges {

    @Input({ required: true }) share!: ConnectionShare;

    /** For specs: the clock "2 hours ago" is counted from. */
    @Input() now: () => Date = () => new Date();

    @ViewChild('panel') panel?: Popover;

    lastUploadAt: string | null = null;
    files: UploadedFile[] = [];
    loading = false;
    failed = false;
    loaded = false;

    constructor(private shares: ConnectionShareService) {}

    ngOnChanges(changes: SimpleChanges): void {
        if (changes['share']) {
            this.lastUploadAt = this.share.lastUploadAt ?? null;
            this.files = [];
            this.loaded = false;
            this.failed = false;
        }
    }

    get label(): string {
        return this.lastUploadAt
            ? `Last upload ${relativeTime(this.lastUploadAt, this.now())}`
            : 'No uploads yet';
    }

    get lastUploadTitle(): string {
        return this.lastUploadAt ? fullDate(this.lastUploadAt) : '';
    }

    toggle(event: Event): void {
        this.panel?.toggle(event);
        if (!this.loading) this.load();
    }

    load(): void {
        this.loading = true;
        this.failed = false;
        this.shares.uploads(this.share.shareId).subscribe({
            next: uploads => {
                this.files = uploads.files;
                this.lastUploadAt = uploads.lastUploadAt;
                this.loading = false;
                this.loaded = true;
            },
            error: () => {
                this.loading = false;
                this.failed = true;
            },
        });
    }

    /** The file's path below the shared folder, which is where the person put it. */
    nameOf(file: UploadedFile): string {
        const prefix = this.share.keyPrefix ?? '';
        return prefix && file.key.startsWith(prefix) ? file.key.slice(prefix.length) : file.key;
    }

    detailOf(file: UploadedFile): string {
        return [sizeLabel(file.size), relativeTime(file.uploadedAt, this.now())].filter(Boolean).join(' · ');
    }

    titleOf(file: UploadedFile): string {
        return `${file.bucket}/${file.key}, ${fullDate(file.uploadedAt)}`;
    }
}
