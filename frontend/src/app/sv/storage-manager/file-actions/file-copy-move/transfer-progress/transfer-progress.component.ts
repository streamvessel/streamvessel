import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, NgZone } from '@angular/core';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { Observable } from 'rxjs';
import { groupRows } from '../../../common/progress-groups';
import { BackgroundPanelSlotsService } from '../../../common/background-panel-slots.service';
import { wordOverall } from '../../../common/progress-panel/panel-overall';
import { PanelState, ProgressPanelHost } from '../../../common/progress-panel/progress-panel-host';
import { DeletionProgress, TransferProgressData, TransferWords } from './TransferProgressData';

/**
 * The copy and move panel: TransferProgressData worded for the shared ProgressPanelComponent,
 * plus the folder-delete rows only transfers have.
 */
@Component({
    selector: 'app-transfer-progress',
    templateUrl: './transfer-progress.component.html',
    styleUrls: ['./transfer-progress.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false
})
export class TransferProgressComponent extends ProgressPanelHost {
    deletions: DeletionProgress[] = [];

    private readonly transferProgressData: TransferProgressData;
    private words: TransferWords;
    private single = false;
    private holdsTransfers = false;
    private state: PanelState = { title: '', running: false };

    constructor(dynamicDialogConfig: DynamicDialogConfig,
                hostElement: ElementRef,
                slots: BackgroundPanelSlotsService,
                changes: ChangeDetectorRef,
                zone: NgZone) {
        super(dynamicDialogConfig, hostElement, slots, changes, zone, 'Transfer progress');
        this.transferProgressData = dynamicDialogConfig.data.transferProgressData;
    }

    protected rowChanges(): Observable<unknown>[] {
        const data = this.transferProgressData;
        return [data.fileProgressChange, data.folderProgressChange, data.deletionChange];
    }

    protected byteReadings(): Observable<unknown> {
        return this.transferProgressData.bytes$;
    }

    /** A byte reading changes the header's numbers alone; everything else waits for `regroup`. */
    protected refresh(regroup: boolean): PanelState {
        const data = this.transferProgressData;
        const overall = data.overallProgress();
        if (regroup) {
            this.words = data.words();
            this.groups = groupRows(data.filesProgress, data.foldersProgress, this.words.did);
            this.deletions = data.deletions;
            this.places = data.placeCount();
            this.showDestinations = this.places > 1;
            // A rename moves no bytes, however many the objects hold.
            this.showBytes = !data.onlyRenames();
            this.single = data.singleObject();
            this.showList = !this.single;
            this.holdsTransfers = data.holdsTransfers();
            const transferring = data.hasPendingTransfers();
            const running = transferring || data.hasStoppableDeletions();
            this.closeLabel = transferring ? this.words.stop : running ? 'Stop deleting' : 'Close';
            this.retryableCount = data.retryableCount();
            this.state = { title: data.title(overall, this.places), running };
        }
        // The panel holds folder deletes too, and one running or failed is not a finished panel.
        const complete = !this.state.running && !overall.anyFailure && overall.completed > 0
            && this.deletions.every(row => row.status === 'done');
        this.overall = this.holdsTransfers
            ? wordOverall(overall, {
                did: this.words.did, label: this.words.label, noun: 'objects',
                showBytes: this.showBytes, single: this.single,
                complete: complete ? this.words.complete : null,
            })
            : null;
        return this.state;
    }

    protected retryFailed(): void {
        this.transferProgressData.retryAllFailed();
    }
}
