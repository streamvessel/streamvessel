import { Component, inject, ChangeDetectionStrategy } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { AnalyticsService } from '../../../../../service/analytics.service';
import { ObjectViewEvent } from '../../../../storage-manager/file-actions/file-viewer/ObjectViewEvent';
import { holdsPicture, viewerFor } from '../../../../storage-manager/file-actions/file-viewer/viewer-routing';
import { ViewerHost } from '../../../../storage-manager/file-actions/file-viewer/viewer-host';
import { RenewLink } from '../media-renewal.directive';
import { FRAMES_NATIVE_VIEWERS } from '../framed/frame-channel';
import { FrameSource, MEDIA_VIEWER_PAGE } from '../framed/frame-protocol';
import { MediaLike } from '../framed/host-media';
import { sandboxedViewerPage } from '../sandboxed-frame-fetch';

/** `m:ss`, or `h:mm:ss` from an hour up. Empty until the duration is known. */
export function formatDuration(seconds: number | undefined): string {
    if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) { return ''; }
    const whole = Math.round(seconds);
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = String(whole % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/**
 * Video and audio alike, on one `<video>` element (which plays sound alone as well). An audio
 * file shows as a card: the name, duration and size over a player as wide as the card. A video
 * found at its metadata to hold no picture becomes that card around the same element, so what
 * it has loaded stays.
 */
@Component({
    selector: 'app-media-player',
    templateUrl: './media-player.component.html',
    styleUrls: ['./media-player.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class MediaPlayerComponent {
    private readonly analytics = inject(AnalyticsService);

    /** The element is drawn in a sandboxed frame (desktop). */
    readonly framed = inject(FRAMES_NATIVE_VIEWERS);
    /** A constant per build, never anything from the file or the connection. */
    readonly page: SafeResourceUrl = inject(DomSanitizer).bypassSecurityTrustResourceUrl(sandboxedViewerPage(MEDIA_VIEWER_PAGE));
    /** What the frame plays: the whole file where it was read into one, else the link. */
    readonly source: FrameSource;
    /** Set on the element itself: a `<source type>` announced every file as mp4. */
    readonly url: string;
    readonly event: ObjectViewEvent | undefined;
    /** Fetches a fresh link when this one expires mid-viewing. Absent for an object URL. */
    readonly renew: RenewLink | undefined;
    readonly isAudio: boolean;
    /** The card rather than the frame: an audio file, or a video with no picture. */
    asCard: boolean;
    duration = '';
    note = '';

    constructor() {
        const data = inject(DynamicDialogConfig).data;
        this.url = data.url;
        this.event = data.event;
        this.renew = data.renew;
        // The window's object URL belongs to the page's origin, which the frame's is not.
        this.source = data.blob instanceof Blob ? { blob: data.blob } : { url: data.url };
        this.isAudio = viewerFor(this.extension) === 'audio';
        this.asCard = this.isAudio;
        // The window lowered its spinner just before creating this player, which holds it
        // until the metadata (MediaStateDirective lowers it, or fails).
        inject(ViewerHost).setLoading(true);
    }

    get label(): string { return (this.isAudio ? 'Audio: ' : 'Video: ') + this.name; }

    get name(): string { return this.event?.name ?? ''; }
    get extension(): string { return this.event?.extension ?? ''; }

    onMetadata(media: MediaLike): void {
        const { videoWidth, videoHeight, duration } = media;
        this.duration = formatDuration(duration);
        if (!this.asCard && !videoWidth && !videoHeight) {
            this.asCard = true;
            // HEVC from an iPhone, in Chrome: the sound plays and the picture does not.
            this.note = holdsPicture(this.extension) ? "This browser can't show its picture; only its sound plays." : '';
        }
    }

    /** A stream may learn its length only after the metadata, or correct it while it plays. */
    onDurationChange(media: MediaLike): void {
        this.duration = formatDuration(media.duration);
    }

    onPlay(): void {
        this.isAudio ? this.analytics.trackAudioPlay() : this.analytics.trackVideoPlay();
    }

    onPause(): void {
        this.isAudio ? this.analytics.trackAudioPause() : this.analytics.trackVideoPause();
    }
}
