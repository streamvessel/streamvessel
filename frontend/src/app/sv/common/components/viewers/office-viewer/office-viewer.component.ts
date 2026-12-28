import { Component, DestroyRef, ElementRef, inject, NgZone, OnDestroy, OnInit, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { ColorSchemeService } from '../../../../../service/color-scheme.service';
import { chromeExtension } from '../../../../../service/target';
import { OfficeFormat, officeFormatOf } from '../../../../storage-manager/common/file-types';
import { ObjectViewEvent } from '../../../../storage-manager/file-actions/file-viewer/ObjectViewEvent';
import { ViewerHost } from '../../../../storage-manager/file-actions/file-viewer/viewer-host';
import { pressForwardedKey } from '../framed/frame-channel';
import { fetchFile, fetchText, reportOpeningFailure, sandboxedViewerPage } from '../sandboxed-frame-fetch';

/** In load order. Unminified in the extension, whose store refuses minified code. */
export const OFFICE_CODE: Readonly<Record<OfficeFormat, readonly string[]>> = chromeExtension()
    ? {
        word: ['assets/office/jszip/jszip.js', 'assets/office/docx-preview/docx-preview.js'],
        spreadsheet: ['assets/office/xlsx/cpexcel.js', 'assets/office/xlsx/xlsx.js'],
    }
    : {
        word: ['assets/office/jszip/jszip.min.js', 'assets/office/docx-preview/docx-preview.min.js'],
        spreadsheet: ['assets/office/xlsx/xlsx.full.min.js'],
    };

export const OFFICE_VIEWER_PAGE = 'assets/office-viewer/viewer.html';

/** The most sheets the frame may report. */
const MAX_SHEETS = 10_000;

/**
 * Shows a Word document or workbook in `src/office-viewer/`, framed like the PDF viewer with
 * `sandbox="allow-scripts"` and never `allow-same-origin`, so a file that breaks a parser reaches
 * neither the app's cookies nor /be.
 */
@Component({
    selector: 'app-office-viewer',
    templateUrl: './office-viewer.component.html',
    styleUrls: ['./office-viewer.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class OfficeViewerComponent implements OnInit, OnDestroy {
    error: string = null;
    /** A constant per build, never anything from the file or the connection. */
    readonly page: SafeResourceUrl = inject(DomSanitizer).bypassSecurityTrustResourceUrl(sandboxedViewerPage(OFFICE_VIEWER_PAGE));

    @ViewChild('frame', { static: true })
    frame: ElementRef<HTMLIFrameElement>;

    private readonly url: string;
    private readonly format: OfficeFormat | undefined;
    private opening: Promise<{ code: string[]; data: ArrayBuffer }>;
    private sent = false;
    /** Closing the window stops the file's download. */
    private readonly download = new AbortController();
    private readonly listener = (event: MessageEvent) => this.onMessage(event);

    private readonly host = inject(ViewerHost, { optional: true });
    private readonly colorScheme = inject(ColorSchemeService);
    private readonly destroyRef = inject(DestroyRef);
    private readonly zone = inject(NgZone);

    constructor() {
        const data = inject(DynamicDialogConfig).data as { event: ObjectViewEvent; url: string };
        this.url = data.url;
        this.format = officeFormatOf(data.event?.extension, data.event?.name);
    }

    ngOnInit(): void {
        if (!this.format) {
            this.error = 'This kind of file is not shown here.';
            return;
        }
        // Started now, while the frame loads; handed over when it says it is ready.
        this.opening = this.load(this.format);
        reportOpeningFailure(this.opening, {
            signal: this.download.signal, host: this.host, zone: this.zone, noun: 'file',
            show: message => this.error = message,
        });
        this.zone.runOutsideAngular(() => window.addEventListener('message', this.listener));
    }

    ngOnDestroy(): void {
        window.removeEventListener('message', this.listener);
        this.download.abort();
    }

    private async load(format: OfficeFormat) {
        const [data, ...code] = await Promise.all([
            fetchFile(this.url, this.download.signal),
            ...OFFICE_CODE[format].map(path => fetchText(path)),
        ]) as [ArrayBuffer, ...string[]];
        return { code, data };
    }

    private onMessage(event: MessageEvent): void {
        const frame = this.frame.nativeElement.contentWindow;
        if (!frame || event.source !== frame || !event.data) {
            return;
        }
        const message = event.data;
        if (message.type === 'ready' && !this.sent) {
            this.sent = true;
            this.colorScheme.dark$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(dark =>
                // Security: the sandboxed frame has no origin to name; replies are checked by `event.source`.
                frame.postMessage({ type: 'scheme', dark }, '*')); // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
            // Security: as above.
            this.opening.then(({ code, data }) => frame.postMessage({ type: 'open', format: this.format, code, data }, '*', [data]), () => undefined); // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
        } else if (message.type === 'key') {
            pressForwardedKey(this.frame.nativeElement, message.key);
        } else if (message.type === 'shown' && Number.isInteger(message.sheets)
            && message.sheets > 0 && message.sheets < MAX_SHEETS) {
            const sheets: number = message.sheets;
            this.zone.run(() => this.host?.describe(sheets === 1 ? '1 sheet' : `${sheets} sheets`));
        }
    }
}

