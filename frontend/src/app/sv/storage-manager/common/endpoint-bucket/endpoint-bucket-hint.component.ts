import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from '@angular/core';
import { conflictsWithTypedBucket, EndpointBucketDetection } from '@stream-vessel/s3-endpoint-kit';

@Component({
    selector: 'app-endpoint-bucket-hint',
    templateUrl: './endpoint-bucket-hint.component.html',
    styleUrls: ['./endpoint-bucket-hint.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class EndpointBucketHintComponent {
    @Input() detection!: EndpointBucketDetection;
    @Input() existingBucketPath: string | null = null;
    @Output() accept = new EventEmitter<void>();
    @Output() dismiss = new EventEmitter<void>();

    get hasConflict(): boolean {
        return conflictsWithTypedBucket(this.existingBucketPath, this.detection);
    }

    get messageText(): string {
        if (this.hasConflict) {
            return `Endpoint URL points at bucket ${this.detection.extractedBucket}, but Bucket / path says ${this.existingBucketPath}. Replace with ${this.detection.extractedBucket}?`;
        }
        return `This URL appears to include a bucket name (${this.detection.extractedBucket}). Move to Bucket / path?`;
    }
}
