import { Component, ElementRef, OnDestroy, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { ConnectionScope } from "../../common/connection-scope";
import { FileDownloaderService } from "./file-downloader.service";
import { Subscription } from "rxjs";
import { revokeIfObjectUrl } from "../../common/object-url";

/** How long an object URL outlives the click that downloads it: the browser resolves it as the
 *  download starts, and this is far longer than that takes. */
const OBJECT_URL_GRACE_MS = 60_000;

export interface FileDownloadEvent {
    storageDescriptor: ConnectionScope,
    key: string,
    name: string,
    /** From the listing. Given, a large file that would be read whole first is asked about. */
    size?: number
}

@Component({
    selector: 'app-file-downloader',
    // The click is ours, not the user's: let out, it closes whatever menu they have open by then.
    template: `<a #downloader style="display: none" (click)="$event.stopPropagation()"></a>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class FileDownloaderComponent implements OnDestroy {

    @ViewChild('downloader')
    anchorElementRef: ElementRef;

    downloadTrigger: Subscription;


    constructor(private fileDownloadService: FileDownloaderService) {
        // No catchError here — it would kill the stream for the session.
        this.downloadTrigger = this.fileDownloadService.downloads()
            .subscribe(({ downloadUrl, downloadFileName }) => {
                setTimeout(() => this.downloadWithAnchorElement(downloadUrl, downloadFileName), 500)
            })

    }

    ngOnDestroy(): void {
        this.downloadTrigger.unsubscribe();
    }

    /** Set on the anchor at the click, never bound: several downloads land within the delay, and a
     *  binding would point every click at the last one's link. */
    private downloadWithAnchorElement(url: string, name: string) {
        const anchor: HTMLAnchorElement = this.anchorElementRef.nativeElement;
        anchor.href = url;
        anchor.download = name;
        anchor.click();
        // A file extracted in the tab arrives as an object URL, which pins its bytes until revoked.
        setTimeout(() => revokeIfObjectUrl(url), OBJECT_URL_GRACE_MS);
    }
}
