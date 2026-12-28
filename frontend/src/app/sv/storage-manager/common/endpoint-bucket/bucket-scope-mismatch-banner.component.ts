import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from '@angular/core';
import { conflictsWithTypedBucket, EndpointBucketDetection } from '@stream-vessel/s3-endpoint-kit';

@Component({
    selector: 'app-bucket-scope-mismatch-banner',
    templateUrl: './bucket-scope-mismatch-banner.component.html',
    styleUrls: ['./bucket-scope-mismatch-banner.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class BucketScopeMismatchBannerComponent {
    @Input() detection!: EndpointBucketDetection;
    @Input() existingBucketPath: string | null = null;
    @Output() accept = new EventEmitter<void>();

    get hasConflict(): boolean {
        return conflictsWithTypedBucket(this.existingBucketPath, this.detection);
    }

    get messageText(): string {
        if (this.hasConflict) {
            return `Endpoint URL points at bucket ${this.detection.extractedBucket} but Bucket / path says ${this.existingBucketPath}. Use ${this.detection.extractedBucket} instead?`;
        }
        return `The endpoint you entered is actually a bucket URL (${this.detection.extractedBucket}). Move it out of the endpoint and into Bucket / path?`;
    }
}
