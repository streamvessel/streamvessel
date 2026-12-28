import {
    AfterViewInit, Component, ElementRef, NgZone, OnDestroy, ViewChild, inject, ChangeDetectionStrategy,
} from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { firstValueFrom } from 'rxjs';
import { AnalyticsService } from '../../../../../service/analytics.service';
import { ObjectViewEvent } from '../../../../storage-manager/file-actions/file-viewer/ObjectViewEvent';
import { ViewerHost } from '../../../../storage-manager/file-actions/file-viewer/viewer-host';
import { RenewLink } from '../media-renewal.directive';
import { ColorSchemeService } from '../../../../../service/color-scheme.service';
import { FrameChannel, FRAMES_NATIVE_VIEWERS, ViewerMessage } from '../framed/frame-channel';
import { LEGACY_VIEWER_PAGE, LegacyEvent, MAX_RELAYED_READS } from '../framed/frame-protocol';
import { sandboxedViewerPage } from '../sandboxed-frame-fetch';

/**
 * The video codecs an AVI or WMV carries that our libav build decodes to a frame WebCodecs takes
 * (`scripts/build-libav.sh` in streamvessel/avbridge), as avbridge names them. Anything
 * else it plays as sound over a black picture, so it is refused instead: Cinepak, Indeo, MS Video 1,
 * and DV, which the build decodes but NTSC's 4:1:1 the bridge cannot hand to WebCodecs.
 */
const DECODED: ReadonlySet<string> = new Set([
    'h264', 'h265', 'mpeg4', 'wmv3', 'vc1', 'mpeg1', 'mpeg2', 'vp8', 'vp9', 'av1', 'mjpeg',
]);

/** Longer than `MEDIA_STALL_MS`: the first file also fetches the 7 MB decoder. */
const START_TIMEOUT_MS = 30_000;

type Diagnostics = { videoCodec?: string; audioCodec?: string };
type PlayerElement = HTMLElement & { src: string; source: Blob; currentTime: number; destroy(): Promise<void> };

/**
 * What the viewer says for avbridge's error, which can carry the signed link and build
 * instructions meant for its developers. Never shown as is.
 */
export function legacyVideoFailure(message: string, codecs: Diagnostics | undefined): string {
    if (/Content-Range/i.test(message)) {
        return "This bucket's CORS rules don't let the browser read the video in parts. Press Apply CORS on "
            + "the connection (or ask the bucket's owner to), then try again.";
    }
    if (/decoder|codec/i.test(message) || (codecs?.videoCodec && !DECODED.has(codecs.videoCodec))) {
        // A decoder that failed to start names the codecs in the message, not the diagnostics.
        const said = /video: ([\w-]+)(?:, audio: ([\w-]+))?/.exec(message);
        const named = (codecs?.videoCodec ? [codecs.videoCodec, codecs.audioCodec] : said?.slice(1) ?? [])
            .filter(Boolean).join(', ');
        return `This video is in a format the player can't decode${named ? ` (${named})` : ''}. Download it to watch.`;
    }
    return "The video couldn't be read. Download it to watch, or try again.";
}

/** An avbridge error that is the browser refusing its fetch of the link, which the window explains. */
export function legacyVideoReadRefused(message: string): boolean {
    return /Failed to fetch|NetworkError|Content-Range/i.test(message);
}

/** What the viewer says when the player itself could not start. */
const PLAYER_DID_NOT_LOAD = "The video player couldn't load. Download the file to watch it.";

/**
 * An AVI or WMV, played by `<avbridge-player>`, which brings its own controls: in software decode
 * it paints a canvas over its video element and hides the element, native controls included.
 *
 * The package is imported on first use, and the element is created and attached outside the
 * Angular zone: it paints on every animation frame and its decoder posts a message per batch,
 * each of which would otherwise be a change detection pass.
 *
 * On desktop the player runs in a sandboxed frame instead (`src/media-viewer/legacy.html`),
 * so a file that breaks one of libav's decoders gets a renderer of its own with no `electronAPI`.
 * The frame reaches no network: it plays a file read whole from its Blob, or asks this component
 * for each range it needs (`relay`), which fetches it from the link and renews a link that has
 * expired. The frame may not go full screen, so the app's button does that (`FullscreenToggleComponent`).
 */
@Component({
    selector: 'app-legacy-video-player',
    template: `
        <div *ngIf="framed" #stage class="stage">
            <!-- The sandbox is static, so it is in place before src is bound. -->
            <iframe #frame sandbox="allow-scripts" [src]="page" referrerpolicy="no-referrer"
                    [title]="label" data-testid="legacy-video-frame"></iframe>
            <app-fullscreen-toggle [stage]="stage" data-testid="legacy-video-fullscreen"></app-fullscreen-toggle>
        </div>`,
    styles: [`
        :host { display: flex; height: 100%; }
        .stage { position: relative; flex: 1 1 auto; min-width: 0; background: #000; }
        .stage iframe { display: block; width: 100%; height: 100%; border: 0; }
    `],
    host: { 'data-testid': 'legacy-video-player' },
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class LegacyVideoPlayerComponent implements AfterViewInit, OnDestroy {
    private readonly zone = inject(NgZone);
    private readonly host = inject(ViewerHost);
    private readonly analytics = inject(AnalyticsService);
    private readonly element: HTMLElement = inject(ElementRef).nativeElement;
    private readonly colorScheme = inject(ColorSchemeService);

    /** The player runs in a sandboxed frame (desktop). */
    readonly framed = inject(FRAMES_NATIVE_VIEWERS);
    /** A constant per build, never anything from the file or the connection. */
    readonly page: SafeResourceUrl = inject(DomSanitizer).bypassSecurityTrustResourceUrl(sandboxedViewerPage(LEGACY_VIEWER_PAGE));
    @ViewChild('frame') private frameRef?: ElementRef<HTMLIFrameElement>;
    private channel?: FrameChannel;
    /** The frame's reads in flight, by its id, so a cancel or closing the viewer stops them. */
    private readonly reads = new Map<number, AbortController>();
    /** A fresh link being had for every read that met the expired one. */
    private renewal: Promise<string> | null = null;
    /** The browser refused a relayed read: the window explains that rather than blaming the file. */
    private readRefused = false;

    private url: string;
    /** Set where the file was read whole: avbridge reads it in memory rather than by Range. */
    private readonly blob: Blob | undefined;
    private readonly event: ObjectViewEvent | undefined;
    private readonly renew: RenewLink | undefined;
    private player: PlayerElement | null = null;
    private destroyed = false;
    /** One renewal per failure; reset once the fresh link plays. */
    private renewed = false;
    private startTimer: ReturnType<typeof setTimeout> | undefined;

    constructor() {
        const data = inject(DynamicDialogConfig).data;
        this.url = data.url;
        this.blob = data.blob;
        this.event = data.event;
        this.renew = data.renew;
        this.host.setLoading(true);
    }

    get label(): string { return `Video: ${this.event?.name ?? ''}`; }

    ngAfterViewInit(): void {
        if (this.framed) {
            this.startFramed();
            return;
        }
        this.zone.runOutsideAngular(() => void this.mount());
    }

    ngOnDestroy(): void {
        this.destroyed = true;
        clearTimeout(this.startTimer);
        this.channel?.close();
        this.reads.forEach(read => read.abort());
        this.reads.clear();
        const player = this.player;
        this.player = null;
        if (player) {
            // Ends its decoder, a read stalled on the network included; the next player has its own.
            this.zone.runOutsideAngular(() => void player.destroy().catch(() => undefined));
            player.remove();
        }
    }

    // ── framed (desktop) ────────────────────────────────────────────────────────

    private startFramed(): void {
        this.channel = new FrameChannel('legacy', () => this.frameRef?.nativeElement,
            message => this.fromFrame(message), this.zone, this.colorScheme.dark$);
        this.zone.runOutsideAngular(() => {
            this.startTimer = setTimeout(() => this.fail("The video didn't start. Download it to watch, or try again."),
                START_TIMEOUT_MS);
        });
        this.channel.send(this.blob
            ? { type: 'load', blob: this.blob, label: this.label }
            : { type: 'load', relayed: true, name: this.event?.name || 'video.avi', label: this.label });
    }

    /** Outside the zone: each handler enters it only for what it draws. */
    private fromFrame(message: ViewerMessage): void {
        if (this.destroyed) { return; }
        switch (message.type) {
            case 'legacy': return this.onFramedEvent(message);
            case 'read': return void this.relay(message.id, message.range);
            case 'cancel':
                this.reads.get(message.id)?.abort();
                this.reads.delete(message.id);
                return;
            default:
                return;
        }
    }

    private onFramedEvent(message: LegacyEvent): void {
        switch (message.event) {
            case 'play':
                this.whileShown(() => this.analytics.trackVideoPlay());
                return;
            case 'pause':
                this.whileShown(() => this.analytics.trackVideoPause());
                return;
            case 'ready': {
                clearTimeout(this.startTimer);
                if (!message.decodable) {
                    this.fail(legacyVideoFailure('decoder', { videoCodec: message.video, audioCodec: message.audio }));
                    return;
                }
                this.whileShown(() => this.host.setLoading(false));
                return;
            }
            case 'error': {
                clearTimeout(this.startTimer);
                if (message.libav) {
                    this.fail(PLAYER_DID_NOT_LOAD);
                } else if (this.readRefused) {
                    this.fail("The video couldn't be read. Download it to watch, or try again.", !this.blob);
                } else {
                    this.fail(legacyVideoFailure(message.decode ? 'decoder' : '',
                        { videoCodec: message.video, audioCodec: message.audio }));
                }
                return;
            }
        }
    }

    /**
     * Answers one read of the frame's from the link: the range it asked for, the headers that say
     * what it is, and the response's body as a stream, handed over rather than read here. An
     * open-ended range (`bytes=N-`, as mediabunny streams) is never buffered in the page, and the
     * frame cancelling the stream stops the fetch. A link the storage refuses as expired (400 or
     * 403) is renewed once, every read meeting it sharing the one renewal, and the read is made
     * again on the fresh link.
     */
    private async relay(id: number, range: { start: number; end?: number } | null): Promise<void> {
        if (this.reads.size >= MAX_RELAYED_READS || this.reads.has(id)) {
            this.channel?.send({ type: 'bytes', id, failed: true });
            return;
        }
        const abort = new AbortController();
        this.reads.set(id, abort);
        try {
            let response = await this.fetchRange(range, abort.signal);
            if ((response.status === 400 || response.status === 403) && this.renew) {
                const used = this.url;
                this.url = await this.freshLink(used);
                if (this.url !== used) {
                    void response.body?.cancel().catch(() => undefined);
                    response = await this.fetchRange(range, abort.signal);
                }
            }
            if (abort.signal.aborted) {
                this.reads.delete(id);
                return;
            }
            const headers: Record<string, string> = {};
            for (const name of ['content-range', 'content-length', 'content-type']) {
                const value = response.headers.get(name);
                if (value) { headers[name] = value; }
            }
            const body = this.counted(id, response.body);
            this.channel?.send({ type: 'bytes', id, status: response.status, headers, body }, undefined, [body]);
        } catch (error) {
            this.reads.delete(id);
            if (abort.signal.aborted) { return; }
            if (error instanceof TypeError) { this.readRefused = true; }
            this.channel?.send({ type: 'bytes', id, failed: true });
        }
    }

    /**
     * `source` as a stream the frame reads, which holds the read's slot in `reads` until it has
     * all been read, the frame cancelled it (which cancels the fetch), or the fetch failed.
     */
    private counted(id: number, source: ReadableStream<Uint8Array> | null): ReadableStream<Uint8Array> {
        const release = () => this.reads.delete(id);
        const reader = source?.getReader();
        return new ReadableStream<Uint8Array>({
            pull: async controller => {
                try {
                    const next = reader ? await reader.read() : { done: true as const, value: undefined };
                    if (next.done) {
                        release();
                        controller.close();
                    } else {
                        controller.enqueue(next.value);
                    }
                } catch (error) {
                    release();
                    controller.error(error);
                }
            },
            cancel: reason => {
                release();
                return reader?.cancel(reason);
            },
        });
    }

    private fetchRange(range: { start: number; end?: number } | null, signal: AbortSignal): Promise<Response> {
        const headers: Record<string, string> = range ? { Range: `bytes=${range.start}-${range.end ?? ''}` } : {};
        // Without credentials: the link is signed.
        return fetch(this.url, { headers, credentials: 'omit', signal });
    }

    /** One renewal for every read that met `expired`; a read after it uses the fresh link. */
    private freshLink(expired: string): Promise<string> {
        if (this.url !== expired) { return Promise.resolve(this.url); }
        this.renewal ??= this.zone.run(() => firstValueFrom(this.renew!()))
            .catch(() => expired)
            .finally(() => { this.renewal = null; });
        return this.renewal;
    }

    // ── in the page (web, extension) ────────────────────────────────────────────

    private async mount(): Promise<void> {
        const scope = globalThis as { AVBRIDGE_LIBAV_BASE?: string };
        scope.AVBRIDGE_LIBAV_BASE ??= new URL('assets/libav', document.baseURI).href;
        this.startTimer = setTimeout(() => this.fail("The video didn't start. Download it to watch, or try again."),
            START_TIMEOUT_MS);
        try {
            await import('avbridge/player');
        } catch (err) {
            console.warn('[legacy-video] avbridge failed to load', err);
            this.fail(PLAYER_DID_NOT_LOAD);
            return;
        }
        if (this.destroyed) { return; }
        const player = document.createElement('avbridge-player') as PlayerElement;
        // Created outside the template, so the component's encapsulated styles cannot match it.
        player.style.cssText = 'flex: 1 1 auto; min-width: 0;';
        player.setAttribute('preload', 'metadata');
        player.setAttribute('playsinline', '');
        player.setAttribute('aria-label', `Video: ${this.event?.name ?? ''}`);
        player.addEventListener('ready', (e: Event) => this.onReady(e as CustomEvent<{ diagnostics?: Diagnostics }>));
        player.addEventListener('error', (e: Event) => this.onError(e as CustomEvent<{ error?: Error; diagnostics?: Diagnostics }>));
        player.addEventListener('play', () => this.whileShown(() => this.analytics.trackVideoPlay()));
        player.addEventListener('pause', () => this.whileShown(() => this.analytics.trackVideoPause()));
        if (this.blob) {
            player.source = this.blob;
        } else {
            player.src = this.url;
        }
        this.element.appendChild(player);
        this.player = player;
    }

    private onReady(e: CustomEvent<{ diagnostics?: Diagnostics }>): void {
        clearTimeout(this.startTimer);
        const codecs = e.detail?.diagnostics;
        if (codecs?.videoCodec && !DECODED.has(codecs.videoCodec)) {
            this.fail(legacyVideoFailure('', codecs));
            return;
        }
        this.renewed = false;
        this.whileShown(() => this.host.setLoading(false));
    }

    private onError(e: CustomEvent<{ error?: Error; diagnostics?: Diagnostics }>): void {
        // The inner <video>'s own error arrives with no detail while avbridge switches strategy.
        const error = e.detail?.error;
        if (!error || this.destroyed) { return; }
        console.warn('[legacy-video]', error.message);
        // A signed link that expired mid-viewing: once, from where it stopped.
        if (this.renew && !this.renewed && /\b40[03]\b|Failed to fetch/i.test(error.message)) {
            this.renewed = true;
            const at = this.player?.currentTime ?? 0;
            this.zone.run(() => this.renew!().subscribe({
                next: url => this.zone.runOutsideAngular(() => {
                    if (!this.player) { return; }
                    this.player.src = url;
                    this.player.currentTime = at;
                }),
                // The new link could not be had: a backend failure, not a refused read.
                error: () => this.fail(legacyVideoFailure(error.message, e.detail?.diagnostics)),
            }));
            return;
        }
        this.fail(legacyVideoFailure(error.message, e.detail?.diagnostics), this.refusedRead(error.message));
    }

    /** A file read whole has no link to refuse. */
    private refusedRead(message: string): boolean {
        return !this.blob && legacyVideoReadRefused(message);
    }

    private whileShown(fn: () => void): void {
        if (!this.destroyed) { this.zone.run(fn); }
    }

    private fail(reason: string, browserRead = false): void {
        clearTimeout(this.startTimer);
        this.whileShown(() => this.host.fail(reason, { title: "Can't play this video", ...(browserRead ? { browserRead } : {}) }));
    }
}
