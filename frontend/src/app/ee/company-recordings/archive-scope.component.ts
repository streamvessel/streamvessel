import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MultiSelectModule } from 'primeng/multiselect';
import { RadioButtonModule } from 'primeng/radiobutton';
import type { ArchiveScope } from '../../extension-points/company-recordings';

/** The archive dialog's "Whose recordings": everyone in the account, or the users chosen here. */
@Component({
    selector: 'app-archive-scope',
    templateUrl: './archive-scope.component.html',
    styleUrls: ['./archive-scope.component.scss'],
    // The dialog's list of users arrives by changing `scope` in place.
    changeDetection: ChangeDetectionStrategy.Eager,
    imports: [FormsModule, MultiSelectModule, RadioButtonModule],
})
export class ArchiveScopeComponent {
    @Input({ required: true }) scope!: ArchiveScope;
}
