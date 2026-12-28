import { Component, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';

@Component({
    selector: 'app-doc-viewer',
    templateUrl: './doc-viewer.component.html',
    styleUrls: ['./doc-viewer.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class DocViewerComponent implements OnInit {

    docPath: string = '';
    private dynamicDialogConfig = inject(DynamicDialogConfig);

    ngOnInit(): void {
        this.docPath = this.dynamicDialogConfig.data?.docPath || '';
    }
}
