import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { DeletionProgress } from './TransferProgressData';

/** The folder-delete rows: in the transfer panel, and in the folder delete dialog. */
@Component({
    selector: 'app-deletion-rows',
    templateUrl: './deletion-rows.component.html',
    styleUrls: ['./deletion-rows.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false
})
export class DeletionRowsComponent {
    @Input() rows: readonly DeletionProgress[] = [];
    /** Off where the outcome below the rows already gives the reason. */
    @Input() showErrors = true;
}
