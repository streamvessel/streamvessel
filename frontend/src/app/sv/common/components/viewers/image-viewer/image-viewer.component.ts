import {
  AfterViewInit, ChangeDetectorRef, Component, DestroyRef, ElementRef, NgZone, ViewChild, inject,
  ChangeDetectionStrategy
} from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { Subscription } from 'rxjs';
import { defaultIfEmpty } from 'rxjs/operators';
import { ObjectViewEvent } from '../../../../storage-manager/file-actions/file-viewer/ObjectViewEvent';
import { ViewerHost, ViewerKeys } from '../../../../storage-manager/file-actions/file-viewer/viewer-host';
import { fileTypeOf, mayBeTransparent } from '../../../../storage-manager/common/file-types';
import { insideZone } from '../../../../../utils/zone';
import { RenewLink } from '../media-renewal.directive';
import { ColorSchemeService } from '../../../../../service/color-scheme.service';
import { FrameChannel, FRAMES_NATIVE_VIEWERS, ViewerMessage } from '../framed/frame-channel';
import { FrameSource, IMAGE_VIEWER_PAGE } from '../framed/frame-protocol';
import { sandboxedViewerPage } from '../sandboxed-frame-fetch';
import {
    actualSize, canZoomIn, canZoomOut, fit, ImageView, initialView, isActualSize, isUpscaled, pannable,
    panBy, percentOf, Point, resize, rotate, Size, toggle, ZOOM_STEP, zoomBy,
} from './image-view';

type Change = (view: ImageView) => ImageView;
const zoomIn: Change = view => zoomBy(view, ZOOM_STEP);
const zoomOut: Change = view => zoomBy(view, 1 / ZOOM_STEP);
const showActualSize: Change = view => actualSize(view);

/** + and − zoom, 0 fits, 1 is 1:1 and R rotates; the window keeps ←/→ and Esc. */
const KEYS = new Map<string, Change>([
    ['+', zoomIn], ['=', zoomIn], ['-', zoomOut], ['_', zoomOut],
    ['0', fit], ['1', showActualSize], ['r', rotate], ['R', rotate],
]);

/** Two taps this close in time and space are a double-tap. A mouse has the system's dblclick. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 24;
/** A press that moves further than this is a drag, not a tap. */
const TAP_SLOP_PX = 6;

/** What an image opened as source (an SVG) is told about saving. */
export const SVG_SOURCE_REASON = 'Opened as source from the image viewer, so it is read-only here';

/** Without a size of its own an SVG lays out at the browser's default object size. */
const NO_INTRINSIC_SIZE: Size = { width: 300, height: 150 };

/**
 * An image, as a pan/zoom surface inside the viewer window's content area. Fitted to the
 * area at first; 1:1, zoom (wheel, pinch, +/−, the toolbar), rotate and drag to pan from there,
 * and a double-click or double-tap toggles fit and 1:1. The window around it owns the header,
 * Download and Next/Previous, so this draws no overlay of its own.
 *
 * Pointer, wheel, key and resize handlers run outside the Angular zone and write the image's
 * box, and the zoom readout, straight to the elements; the zone is entered only when the rest of
 * the toolbar changes, so a pinch or a wheel zoom is not a change detection pass per event.
 * Keys come from the window (`ViewerKeys`), which owns the one keydown listener.
 *
 * On desktop the `<img>` is drawn in a sandboxed frame (`src/media-viewer/image.html`), so
 * an image that breaks a native decoder gets a renderer of its own with no `electronAPI`. The
 * frame lies under the stage and takes no pointer events, so every gesture is still the stage's;
 * the box this computes is posted to the frame instead of written to the element, and the frame
 * reports the load, the natural size and a failure.
 */
@Component({
    selector: 'app-image-viewer',
    templateUrl: './image-viewer.component.html',
    styleUrls: ['./image-viewer.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class ImageViewerComponent implements AfterViewInit, ViewerKeys {
    private readonly host = inject(ViewerHost);
    private readonly zone = inject(NgZone);
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly destroyRef = inject(DestroyRef);

    @ViewChild('stage', { static: true }) private stageRef!: ElementRef<HTMLElement>;
    @ViewChild('image') private imageRef?: ElementRef<HTMLImageElement>;
    @ViewChild('frame') private frameRef?: ElementRef<HTMLIFrameElement>;

    /** The image is drawn in a sandboxed frame (desktop). */
    readonly framed = inject(FRAMES_NATIVE_VIEWERS);
    /** A constant per build, never anything from the file or the connection. */
    readonly page: SafeResourceUrl = inject(DomSanitizer).bypassSecurityTrustResourceUrl(sandboxedViewerPage(IMAGE_VIEWER_PAGE));
    private channel?: FrameChannel;
    /** Where the window read the whole file: the frame makes its own object URL of it. */
    private readonly blob: Blob | undefined;
    @ViewChild('zoom') private zoomRef?: ElementRef<HTMLElement>;

    url: string;
    readonly event: ObjectViewEvent | undefined;
    /** Fetches a fresh link when this one has expired. Absent for an object URL. */
    private readonly renew: RenewLink | undefined;
    private renewed = false;
    private renewal?: Subscription;

    /** Null until the image has loaded and its natural size is known. */
    view: ImageView | null = null;
    /** What the toolbar last drew, so a drag or a zoom does not redraw it. */
    private drawn = '';

    private readonly pointers = new Map<number, Point>();
    /** The area's box for the length of a gesture, which neither moves nor resizes it. */
    private gestureRect: DOMRect | null = null;
    private press: { id: number; start: Point; moved: boolean } | null = null;
    private lastTap: { at: Point; time: number } | null = null;

    constructor() {
        const data = inject(DynamicDialogConfig).data;
        this.url = data.url;
        this.event = data.event;
        this.renew = data.renew;
        this.blob = data.blob instanceof Blob ? data.blob : undefined;
        if (this.framed) {
            this.channel = new FrameChannel('image', () => this.frameRef?.nativeElement,
                message => this.fromFrame(message), this.zone, inject(ColorSchemeService).dark$);
            this.destroyRef.onDestroy(() => this.channel!.close());
            this.loadInFrame();
        }
        // The window lowered its spinner just before creating this viewer; it stays up until
        // the image has loaded, so a large one is not drawn a strip at a time.
        this.host.setLoading(true);
    }

    get name(): string { return this.event?.name ?? ''; }
    get extension(): string { return (this.event?.extension ?? '').toLowerCase(); }
    get transparent(): boolean { return mayBeTransparent(this.extension); }
    /** A vector redraws sharp at any size, so it is never pixelated. */
    get isSvg(): boolean { return this.extension === 'svg'; }
    /** An image that is also text (an SVG), which the type table gives a language. */
    get hasSource(): boolean { return !!fileTypeOf(this.extension, this.name)?.language; }

    get percent(): number { return this.view ? percentOf(this.view) : 100; }
    get fitted(): boolean { return this.view?.mode === 'fit'; }
    get actual(): boolean { return !!this.view && isActualSize(this.view); }
    get canZoomIn(): boolean { return !!this.view && canZoomIn(this.view); }
    get canZoomOut(): boolean { return !!this.view && canZoomOut(this.view); }
    /** A raster fitted larger than 1:1 says so, or its blocky pixels read as a fault; a vector stays sharp. */
    get upscaled(): boolean { return !!this.view && isUpscaled(this.view) && !this.isSvg; }

    ngAfterViewInit(): void {
        const stage = this.stageRef.nativeElement;
        this.zone.runOutsideAngular(() => {
            const listen = <K extends keyof HTMLElementEventMap>(
                target: HTMLElement, type: K, handler: (event: HTMLElementEventMap[K]) => void,
                options?: AddEventListenerOptions) => {
                target.addEventListener(type, handler as EventListener, options);
                this.destroyRef.onDestroy(() => target.removeEventListener(type, handler as EventListener, options));
            };
            listen(stage, 'wheel', event => this.onWheel(event), { passive: false });
            listen(stage, 'pointerdown', event => this.onPointerDown(event));
            listen(stage, 'pointermove', event => this.onPointerMove(event));
            listen(stage, 'pointerup', event => this.onPointerUp(event));
            listen(stage, 'pointercancel', event => this.onPointerEnd(event));
            // A capture taken away mid-drag (a dialog, a tooltip) ends that pointer as surely as an up.
            listen(stage, 'lostpointercapture', event => this.onPointerEnd(event));
            listen(stage, 'dblclick', event => this.onDoubleClick(event));
            const observer = new ResizeObserver(() => {
                this.gestureRect = null;
                if (this.view) { this.commit(resize(this.view, this.areaSize())); }
            });
            observer.observe(stage);
            this.destroyRef.onDestroy(() => observer.disconnect());
        });
        this.destroyRef.onDestroy(() => this.renewal?.unsubscribe());
    }

    // ── the image ───────────────────────────────────────────────────────────────

    onLoad(natural?: Size): void {
        const { width, height } = natural
            ?? { width: this.imageRef!.nativeElement.naturalWidth, height: this.imageRef!.nativeElement.naturalHeight };
        const sized = width > 0 && height > 0;
        this.renewed = false;
        this.commit(initialView(sized ? { width, height } : NO_INTRINSIC_SIZE, this.areaSize()));
        if (sized) {
            this.host.describe(`${width} × ${height}`);
        }
        this.host.setLoading(false);
    }

    /**
     * A link that has expired is renewed once. `<img>` reports a network failure and a
     * format it cannot decode alike, so whatever fails on the fresh link is the file's: the
     * window's error state, with Download, rather than a broken-image glyph. The policy is
     * `MediaRenewalDirective`'s for video and audio, which can tell a network error apart.
     */
    onError(): void {
        if (this.renew && !this.renewed) {
            this.renewed = true;
            this.renewal?.unsubscribe();
            // A connector may answer from outside the zone, and the new `src` is a binding.
            // A renewal that ends with no link is the same as the same link: nothing new to load.
            this.renewal = this.renew().pipe(defaultIfEmpty(this.url), insideZone(this.zone)).subscribe({
                next: url => {
                    // A link signed again within the same second is the same link: setting it
                    // would load nothing and report nothing, leaving the spinner up for good.
                    if (url === this.url) {
                        this.failToShow();
                        return;
                    }
                    this.url = url;
                    this.loadInFrame();
                    this.cdr.markForCheck();
                },
                error: () => this.failToShow(),
            });
            return;
        }
        this.failToShow();
    }

    private loadInFrame(): void {
        if (!this.channel) { return; }
        const source: FrameSource = this.blob && !this.renewed ? { blob: this.blob } : { url: this.url };
        this.channel.send({ type: 'load', ...source });
        this.channel.send({ type: 'label', text: this.name }, 'label');
    }

    /** Outside the zone, like the element's own events would be; each handler enters it as it needs. */
    private fromFrame(message: ViewerMessage): void {
        if (message.type === 'image') {
            this.zone.run(() => message.event === 'load'
                ? this.onLoad({ width: message.width, height: message.height })
                : this.onError());
        }
    }

    private failToShow(): void {
        const type = this.extension ? ` (${this.extension.toUpperCase()})` : '';
        this.host.fail(
            'The file may be damaged, or in a format this browser does not decode. Download it to open it in another app.',
            { title: `This browser can't show this image${type}` });
    }

    // ── the toolbar ─────────────────────────────────────────────────────────────

    zoomIn(): void { this.apply(zoomIn); }
    zoomOut(): void { this.apply(zoomOut); }
    fitToArea(): void { this.apply(fit); }
    showActualSize(): void { this.apply(showActualSize); }
    rotateClockwise(): void { this.apply(rotate); }

    /** From the window, outside the zone, once its gate has let the key through. */
    onViewerKey(event: KeyboardEvent): boolean {
        const change = KEYS.get(event.key);
        if (!change || !this.view) { return false; }
        this.apply(change);
        return true;
    }

    viewSource(): void {
        this.host.openAsText(SVG_SOURCE_REASON);
    }

    // ── input, outside the zone ─────────────────────────────────────────────────

    private onWheel(event: WheelEvent): void {
        if (!this.view) { return; }
        event.preventDefault();
        // A notched wheel reports about 100 per notch, Ctrl held or not; a trackpad pinch arrives
        // as a ctrlKey wheel of a few units per frame, and gets the steeper rate. Both come out
        // near one step a notch.
        const delta = event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 33
            : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 800 : 1);
        const pinch = event.ctrlKey && Math.abs(delta) < 50;
        this.apply(view => zoomBy(view, Math.exp(-delta * (pinch ? 0.01 : 0.0022)), this.pointIn(event)));
    }

    private onPointerDown(event: PointerEvent): void {
        if (!this.view || this.onToolbar(event) || event.button > 0) { return; }
        const point = this.pointIn(event);
        this.pointers.set(event.pointerId, point);
        try {
            // A drag that leaves the area keeps moving the image.
            this.stageRef.nativeElement.setPointerCapture(event.pointerId);
        } catch {
            // Not a live pointer (a synthetic event): nothing to capture.
        }
        this.press = this.pointers.size === 1
            ? { id: event.pointerId, start: point, moved: false }
            : null;
        event.preventDefault();
    }

    private onPointerMove(event: PointerEvent): void {
        const previous = this.pointers.get(event.pointerId);
        if (!previous || !this.view) { return; }
        const point = this.pointIn(event);
        if (this.pointers.size >= 2) {
            // Pinch: the two pointers' distance scales the image about their midpoint, which also pans.
            const [a, b] = Array.from(this.pointers.entries()).slice(0, 2);
            const other = a[0] === event.pointerId ? b[1] : a[1];
            const before = Math.hypot(previous.x - other.x, previous.y - other.y);
            const after = Math.hypot(point.x - other.x, point.y - other.y);
            const mid = { x: (point.x + other.x) / 2, y: (point.y + other.y) / 2 };
            const midBefore = { x: (previous.x + other.x) / 2, y: (previous.y + other.y) / 2 };
            this.pointers.set(event.pointerId, point);
            if (before > 0) {
                this.apply(view => panBy(zoomBy(view, after / before, midBefore), mid.x - midBefore.x, mid.y - midBefore.y));
            }
            return;
        }
        this.pointers.set(event.pointerId, point);
        if (this.press && Math.hypot(point.x - this.press.start.x, point.y - this.press.start.y) > TAP_SLOP_PX) {
            this.press.moved = true;
        }
        if (pannable(this.view)) {
            this.stageRef.nativeElement.classList.add('panning');
            this.apply(view => panBy(view, point.x - previous.x, point.y - previous.y));
        }
    }

    private onPointerUp(event: PointerEvent): void {
        const press = this.press;
        this.onPointerEnd(event);
        if (!press || press.id !== event.pointerId || press.moved || !this.view
            || event.pointerType === 'mouse') { return; }
        // A double-tap, by time and place: a touch screen's dblclick is not reliable.
        const at = this.pointIn(event);
        const last = this.lastTap;
        if (last && event.timeStamp - last.time < DOUBLE_TAP_MS
            && Math.hypot(at.x - last.at.x, at.y - last.at.y) < DOUBLE_TAP_PX) {
            this.lastTap = null;
            this.apply(view => toggle(view, at));
            return;
        }
        this.lastTap = { at, time: event.timeStamp };
    }

    /** A mouse's double-click, at the system's own speed. */
    private onDoubleClick(event: MouseEvent): void {
        if (!this.view || this.onToolbar(event)) { return; }
        const at = this.pointIn(event);
        this.apply(view => toggle(view, at));
    }

    private onPointerEnd(event: PointerEvent): void {
        this.pointers.delete(event.pointerId);
        if (this.press?.id === event.pointerId || this.pointers.size === 0) { this.press = null; }
        if (this.pointers.size === 0) {
            this.gestureRect = null;
            this.stageRef.nativeElement.classList.remove('panning');
        }
    }

    // ── internals ───────────────────────────────────────────────────────────────

    private apply(change: Change): void {
        if (this.view) { this.commit(change(this.view)); }
    }

    /** Writes the image's box, and redraws the toolbar only when what it shows has changed. */
    private commit(view: ImageView): void {
        this.view = view;
        const { natural, scale, rotation, x, y } = view;
        // Square pixels when a raster is scaled up; a vector redraws sharp at any size.
        const pixelated = scale > 1 && !isActualSize(view) && !this.isSvg;
        if (this.channel) {
            this.channel.send({ type: 'place', width: natural.width * scale, height: natural.height * scale,
                x, y, rotation, pixelated, checkerboard: this.transparent }, 'place');
        } else if (this.imageRef) {
            const image = this.imageRef.nativeElement;
            image.style.width = `${natural.width * scale}px`;
            image.style.height = `${natural.height * scale}px`;
            image.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px) rotate(${rotation}deg)`;
            image.classList.add('placed');
            image.classList.toggle('pixelated', pixelated);
        }
        this.stageRef.nativeElement.classList.toggle('pannable', pannable(view));
        // The readout's own text node, which its binding also writes: it changes on every step of
        // a zoom, and a change detection pass per wheel or pinch event is what this avoids.
        const readout = this.zoomRef?.nativeElement.firstChild;
        if (readout) { readout.nodeValue = `${percentOf(view)}%`; }
        const drawn = [view.mode, canZoomIn(view), canZoomOut(view), isActualSize(view),
            isUpscaled(view) ? percentOf(view) : ''].join('|');
        if (drawn !== this.drawn) {
            this.drawn = drawn;
            this.zone.run(() => this.cdr.markForCheck());
        }
    }

    private areaSize(): Size {
        const stage = this.stageRef.nativeElement;
        return { width: stage.clientWidth, height: stage.clientHeight };
    }

    /** The event's position from the area's centre. */
    private pointIn(event: MouseEvent): Point {
        const rect = this.gestureRect ?? this.stageRef.nativeElement.getBoundingClientRect();
        if (this.pointers.size > 0) { this.gestureRect = rect; }
        return { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 };
    }

    private onToolbar(event: Event): boolean {
        return !!(event.target as HTMLElement | null)?.closest?.('.image-toolbar');
    }
}
