import { Component, EventEmitter, Output, ChangeDetectionStrategy } from '@angular/core';
import { FileHandle } from "../../../../common/directives/file-drop-area/dropped-files";
import { LayoutService } from "../../../../../layout/service/app.layout.service";

@Component({
    selector: 'app-file-uploader',
    templateUrl: './file-uploader.component.html',
    styleUrls: ['./file-uploader.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class FileUploaderComponent {

    private filesHandles: FileHandle[] = [];
    isNotMobile: boolean = true;

    @Output()
    filesSelectEventEmitter: EventEmitter<FileHandle[]> = new EventEmitter<FileHandle[]>();

    constructor(layoutService: LayoutService) {
        this.isNotMobile = !layoutService.isMobile();
    }

    onFilesSelect(event: any) {
        const files = event.target.files;
        for (let i = 0; i < files.length; i++) {
               this.filesHandles.push({file: files[i], relativePath: files[i].webkitRelativePath})
        }
        this.filesSelectEventEmitter.emit(this.filesHandles)
        this.resetFileHandles()
    }

    resetFileHandles() {
        this.filesHandles = [];
    }

}
