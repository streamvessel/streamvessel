import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, NgZone } from '@angular/core';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { Observable } from 'rxjs';
import { groupRows } from '../../../common/progress-groups';
import { BackgroundPanelSlotsService } from '../../../common/background-panel-slots.service';
import { wordOverall } from '../../../common/progress-panel/panel-overall';
import { PanelState, ProgressPanelHost } from '../../../common/progress-panel/progress-panel-host';
import { FileUploadProgress, UploadProgressData } from '../file-upload-processor/UploadProgressData';
import { PanelFile } from '../../../common/progress-panel/progress-panel.component';

/** The upload panel: UploadProgressData worded for the shared ProgressPanelComponent. */
@Component({
    selector: 'app-file-upload-progress',
    templateUrl: './file-upload-progress.component.html',
    styles: [':host { display: block; height: 100%; }'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false
})
export class FileUploadProgressComponent extends ProgressPanelHost {
    private readonly uploadProgressData: UploadProgressData;
    private single = false;
    private state: PanelState = { title: '', running: false };

    constructor(dynamicDialogConfig: DynamicDialogConfig,
                hostElement: ElementRef,
                slots: BackgroundPanelSlotsService,
                changes: ChangeDetectorRef,
                zone: NgZone) {
        super(dynamicDialogConfig, hostElement, slots, changes, zone, 'Upload progress');
        this.uploadProgressData = dynamicDialogConfig.data.uploadProgressData;
    }

    protected rowChanges(): Observable<unknown>[] {
        const data = this.uploadProgressData;
        return [data.fileProgressChange, data.directoryProgressChange];
    }

    protected byteReadings(): Observable<unknown> {
        return this.uploadProgressData.bytes$;
    }

    /** A byte reading changes the header's numbers alone; everything else waits for `regroup`. */
    protected refresh(regroup: boolean): PanelState {
        const data = this.uploadProgressData;
        const overall = data.overallProgress();
        if (regroup) {
            this.groups = groupRows(data.filesProgress, data.directoriesProgress);
            this.places = data.placeCount();
            this.showDestinations = this.places > 1;
            this.single = data.singleFile();
            this.showList = !this.single;
            const running = data.hasPendingUploads();
            this.closeLabel = running ? 'Stop uploading' : 'Close';
            // Non-zero only once nothing is in flight, so Retry cannot fire mid-batch.
            this.retryableCount = running ? 0 : data.retryableCount();
            this.state = { title: data.title(overall, this.places), running };
        }
        this.overall = overall.total
            ? wordOverall(overall, {
                did: 'Uploaded', label: 'Upload progress', noun: 'files', showBytes: true, single: this.single,
                complete: !this.state.running && !overall.failed && overall.completed > 0 ? 'Upload complete' : null,
            })
            : null;
        return this.state;
    }

    protected retryFailed(): void {
        this.uploadProgressData.retryAllFailed();
    }

    // Runs inside the zone for the same reason as Retry: the new upload starts from here.
    uploadAs(row: PanelFile): void {
        this.zone.run(() => this.uploadProgressData.uploadAs(row as FileUploadProgress));
    }
}
