import { Component, EventEmitter, Input, Output, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { Popover } from 'primeng/popover';
import { FileHandle } from '../../../common/directives/file-drop-area/dropped-files';

@Component({
    selector: 'app-upload-button',
    templateUrl: './upload-button.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class UploadButtonComponent {
    @Input() label = '';
    /** Its name for a screen reader, shown or not: Upload, or Add files on This PC. */
    @Input() name = 'Upload';
    @Input() disabled = false;
    /** Outlined where the page already shows a filled Upload, as an Upload only folder does. */
    @Input() outlined = false;
    @Output() filesSelected = new EventEmitter<FileHandle[]>();
    // `read`: a host that renders the panel as an unknown element (a spec under
    // NO_ERRORS_SCHEMA) then resolves nothing rather than an ElementRef with no hide().
    @ViewChild('panel', { read: Popover }) panel?: Popover;

    /** Picking files is the end of the panel's job: left open, it sits over the progress
     *  panel that opens beneath it. */
    onFiles(files: FileHandle[]): void {
        this.panel?.hide();
        this.filesSelected.emit(files);
    }
}
