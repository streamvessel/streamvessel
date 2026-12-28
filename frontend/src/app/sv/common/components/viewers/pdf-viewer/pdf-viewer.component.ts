import { Component, DestroyRef, ElementRef, inject, NgZone, OnDestroy, OnInit, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ColorSchemeService } from '../../../../../service/color-scheme.service';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { DynamicDialogConfig } from "primeng/dynamicdialog";
import { ViewerHost } from '../../../../storage-manager/file-actions/file-viewer/viewer-host';
import { chromeExtension } from '../../../../../service/target';
import { pressForwardedKey } from '../framed/frame-channel';
import { fetchFile, fetchOk, fetchText, reportOpeningFailure, sandboxedViewerPage } from '../sandboxed-frame-fetch';

/** The extension ships the files unminified: the Web Store refused `pdf.min.mjs` as obfuscated code. */
const PDFJS_BUILD = chromeExtension() ? '' : '.min';

/** pdf.js itself. The frame cannot load a module from our server, so it is handed the source. */
export const PDFJS_CODE = {
    lib: `assets/pdfjs/build/pdf${PDFJS_BUILD}.mjs`,
    worker: `assets/pdfjs/build/pdf.worker${PDFJS_BUILD}.mjs`,
    viewer: 'assets/pdfjs/web/pdf_viewer.mjs',
} as const;

export const PDF_VIEWER_PAGE = 'assets/pdf-viewer/viewer.html';

/** Where each kind of file pdf.js asks for on demand lives (its `BinaryDataFactory` kinds). */
const ASSET_FOLDERS: Record<string, string> = {
    cMapUrl: 'assets/pdfjs/cmaps/',
    standardFontDataUrl: 'assets/pdfjs/standard_fonts/',
    wasmUrl: 'assets/pdfjs/wasm/',
};

/**
 * The path of a file the frame asked for, or null. The request comes from the frame, which runs
 * whatever the PDF made of pdf.js, so it names a kind we know and a bare file name: nothing it
 * sends reaches another folder of the app, let alone /be.
 */
export function pdfAssetPath(kind: unknown, filename: unknown): string | null {
    if (typeof kind !== 'string' || !Object.hasOwn(ASSET_FOLDERS, kind)) {
        return null;
    }
    if (typeof filename !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(filename)) {
        return null;
    }
    return ASSET_FOLDERS[kind] + filename;
}

/**
 * Shows a PDF in the page `src/pdf-viewer/`, framed with `sandbox="allow-scripts"` and never
 * `allow-same-origin`, so it runs in an opaque origin: a PDF that breaks pdf.js (CVE-2024-4367)
 * cannot read the app's cookies or call /be. The sandbox is static in the template, so it is
 * in place before `src` is bound and the page loads; the spec holds it there.
 */
@Component({
    selector: 'app-pdf-viewer',
    templateUrl: './pdf-viewer.component.html',
    styleUrls: ['./pdf-viewer.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class PdfViewerComponent implements OnInit, OnDestroy {
    error: string = null;
    /** Whether the viewer fills the screen; kept from the document's own event, so Esc counts too. */
    fullscreen = false;
    /** The frame reads or searches on a phone, full screen: our controls step aside with its own. */
    immersive = false;
    readonly fullscreenAvailable = !!document.fullscreenEnabled;
    /** A constant per build, never anything from the file or the connection. */
    readonly page: SafeResourceUrl = inject(DomSanitizer).bypassSecurityTrustResourceUrl(sandboxedViewerPage(PDF_VIEWER_PAGE));

    @ViewChild('stage', { static: true })
    stage: ElementRef<HTMLElement>;

    @ViewChild('frame', { static: true })
    frame: ElementRef<HTMLIFrameElement>;

    private readonly url: string;
    private opening: Promise<{ code: Record<keyof typeof PDFJS_CODE, string>, data: ArrayBuffer }>;
    private sent = false;
    /** Closing the dialog stops the PDF's download, which can be large. */
    private readonly download = new AbortController();
    private readonly listener = (event: MessageEvent) => this.onMessage(event);
    private readonly fullscreenListener = () => this.zone.run(() =>
        this.fullscreen = document.fullscreenElement === this.stage.nativeElement);

    private readonly host = inject(ViewerHost, { optional: true });
    private readonly colorScheme = inject(ColorSchemeService);
    private readonly destroyRef = inject(DestroyRef);

    constructor(dynamicDialogConfig: DynamicDialogConfig, private zone: NgZone) {
        this.url = dynamicDialogConfig.data.url;
    }

    ngOnInit(): void {
        // Started now, while the frame loads; handed over when it says it is ready.
        this.opening = this.load();
        reportOpeningFailure(this.opening, {
            signal: this.download.signal, host: this.host, zone: this.zone, noun: 'PDF',
            show: message => this.error = message,
        });
        this.zone.runOutsideAngular(() => {
            window.addEventListener('message', this.listener);
            document.addEventListener('fullscreenchange', this.fullscreenListener);
        });
    }

    ngOnDestroy(): void {
        window.removeEventListener('message', this.listener);
        document.removeEventListener('fullscreenchange', this.fullscreenListener);
        if (this.fullscreen) {
            document.exitFullscreen().catch(() => undefined);
        }
        this.download.abort();
    }

    /**
     * The app takes the viewer full screen, from its own button: the frame is never allowed to
     * (no `allow="fullscreen"`), because a page that fills the screen can pass for the browser.
     */
    toggleFullscreen(): void {
        const request = this.fullscreen
            ? document.exitFullscreen()
            : this.stage.nativeElement.requestFullscreen();
        request.catch(() => undefined);
    }

    private async load() {
        const [lib, worker, viewer, data] = await Promise.all([
            fetchText(PDFJS_CODE.lib),
            fetchText(PDFJS_CODE.worker),
            fetchText(PDFJS_CODE.viewer),
            fetchFile(this.url, this.download.signal),
        ]);
        return { code: { lib, worker, viewer }, data };
    }

    private onMessage(event: MessageEvent): void {
        const frame = this.frame.nativeElement.contentWindow;
        if (!frame || event.source !== frame || !event.data) {
            return;
        }
        const message = event.data;
        if (message.type === 'ready' && !this.sent) {
            this.sent = true;
            // The frame draws its toolbar and sheets in the app's scheme, and follows a change.
            this.colorScheme.dark$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(dark =>
                // Security: as below, the sandboxed frame has no origin to name.
                frame.postMessage({ type: 'scheme', dark }, '*')); // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
            // Errors are shown by ngOnInit's handler.
            // Security: the frame is sandboxed, so it has no origin to name; replies are checked by `event.source`.
            this.opening.then(({ code, data }) => frame.postMessage({ type: 'open', code, data }, '*', [data]), () => undefined); // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
        } else if (message.type === 'immersive' && typeof message.on === 'boolean') {
            // All the frame can ask for: that the window's header and our button hide or come back.
            const on: boolean = message.on;
            this.zone.run(() => {
                this.immersive = on;
                this.host?.setImmersive(on);
            });
        } else if (message.type === 'key') {
            pressForwardedKey(this.frame.nativeElement, message.key);
        } else if (message.type === 'asset') {
            this.serveAsset(frame, message.id, message.kind, message.filename);
        }
    }

    private serveAsset(frame: Window, id: unknown, kind: unknown, filename: unknown): void {
        const path = pdfAssetPath(kind, filename);
        const reply = path
            ? fetchOk(path).then(response => response.arrayBuffer())
            : Promise.reject(new Error('not served'));
        // Security: as above, the sandboxed frame has no origin to name.
        reply.then(
            bytes => frame.postMessage({ type: 'asset', id, bytes }, '*', [bytes]), // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
            error => frame.postMessage({ type: 'asset', id, error: String(error?.message ?? error) }, '*'), // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
        );
    }
}
