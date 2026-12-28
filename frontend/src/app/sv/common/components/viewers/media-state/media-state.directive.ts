import { Directive, EventEmitter, HostListener, Input, NgZone, OnDestroy, OnInit, Output, inject } from '@angular/core';
import { ViewerFailure, ViewerHost } from '../../../../storage-manager/file-actions/file-viewer/viewer-host';
import { hostMedia, MediaLike } from '../framed/host-media';

/** How long a media element may fetch without data before it is reported as unplayable. */
export const MEDIA_STALL_MS = 8000;

/**
 * `MediaError.code` in words. Only a decode or format failure is about what this browser can
 * play, and only there may another player (a tab, the system's) do better; a network failure
 * or a stop is about the link, and says so. A source refused before any of it arrived
 * (`dataSeen` false) may be a link the bucket answered with an error page, which Chrome
 * reports as an unsupported format too, so that says neither.
 */
export function mediaFailure(error: Pick<MediaError, 'code'> | null | undefined, extension: string,
                             dataSeen = true): ViewerFailure & { reason: string } {
    const stopped = { title: 'The file stopped loading' };
    const cantPlay = { title: cantPlayTitle(extension), offersTab: true };
    switch (error?.code) {
        case 1: return { ...stopped, reason: 'Loading was stopped before the file could play.' };
        case 2: return { ...stopped, reason: 'A network error stopped the download.' };
        case 3: return { ...cantPlay, reason: 'The file is damaged, or uses a feature this browser cannot decode.' };
        case 4: return dataSeen
            ? { ...cantPlay, reason: 'Its format or codec is not supported here.' }
            : { title: "The file couldn't be loaded", reason: 'The link was refused, or its format is not supported here.' };
        default: return { ...cantPlay, reason: 'The browser could not play it.' };
    }
}

function cantPlayTitle(extension: string): string {
    const format = extension.toUpperCase();
    return format ? `This browser can't play this file (${format})` : "This browser can't play this file";
}

/** Fired while fetching, many times a second; answered outside the zone. */
const FETCH_EVENTS = ['loadstart', 'progress', 'suspend'] as const;

/**
 * Loading and failure for one `<video>` or `<audio>`, reported to the viewer window: it lowers
 * the window's spinner at the metadata, and replaces the player with the error state when the
 * element fails or fetches nothing for `MEDIA_STALL_MS`. Without it an unplayable file sat at
 * 0:00 forever, which looked exactly like one still loading.
 */
@Directive({
    // An iframe is a framed `<video>`, driven through `FramedMediaDirective`.
    selector: 'video[appMediaState], audio[appMediaState], iframe[appFramedMedia][appMediaState]',
    exportAs: 'appMediaState',
    standalone: false,
})
export class MediaStateDirective implements OnInit, OnDestroy {
    /** The file's extension, named in the message when it cannot play. */
    @Input('appMediaState') extension = '';

    /**
     * The link can be renewed (MediaRenewalDirective): a network failure is left to the
     * renewal, which reports one it cannot cure through `renewalGaveUp`.
     */
    @Input() renewable = false;

    /** Emitted before the spinner lifts, so a player can change its layout under it. */
    @Output() readonly metadata = new EventEmitter<MediaLike>();

    private readonly host = inject(ViewerHost);
    /** Where the element's events arrive, and the element itself, which differ when it is framed. */
    private readonly target: HTMLElement;
    readonly media: MediaLike;
    private readonly zone = inject(NgZone);
    private readonly fetching = new AbortController();
    private timer: ReturnType<typeof setTimeout> | undefined;
    private settled = false;
    private failed = false;
    /** Any of the file arrived: a refusal after that is about its format, not the link. */
    private dataSeen = false;

    constructor() {
        ({ target: this.target, media: this.media } = hostMedia());
    }

    ngOnInit(): void {
        // Outside Angular: each of these would be a change detection pass, through playback too.
        this.zone.runOutsideAngular(() => FETCH_EVENTS.forEach(type => this.target.addEventListener(type,
            () => type === 'suspend' ? this.onSuspend() : this.arm(type), { signal: this.fetching.signal })));
    }

    ngOnDestroy(): void {
        this.stopWatching();
    }

    @HostListener('loadedmetadata')
    onMetadata(): void {
        if (this.settled) { return; }
        this.stopWatching();
        this.metadata.emit(this.media);
        this.host.setLoading(false);
    }

    @HostListener('error')
    onError(): void {
        const error = this.media.error;
        if (this.renewable && error?.code === MediaError.MEDIA_ERR_NETWORK) { return; }
        this.fail(mediaFailure(error, this.extension, this.settled || this.dataSeen));
    }

    /** The renewal met a network failure a fresh link did not cure, or could not get one. */
    renewalGaveUp(): void {
        this.fail(mediaFailure(this.media.error, this.extension));
    }

    // The browser stopped fetching by choice before the metadata (iOS waits for a tap, and a
    // small file may be all fetched before it is parsed): nothing is wrong, so the clock stops and
    // the spinner lifts. The metadata may still come, and is handled as ever when it does.
    private onSuspend(): void {
        if (this.media.readyState > 0) { return; }
        clearTimeout(this.timer);
        this.zone.run(() => this.host.setLoading(false));
    }

    private fail({ reason, ...failure }: ViewerFailure & { reason: string }): void {
        if (this.failed) { return; }
        this.failed = true;
        this.stopWatching();
        this.host.fail(reason, failure);
    }

    // The clock starts when fetching does, and bytes arriving restart it: a browser that defers
    // loading has not stalled, and neither has a slow one.
    private arm(type: string): void {
        if (type === 'progress') { this.dataSeen = true; }
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.zone.run(() => this.fail({
            title: "The file didn't start loading",
            reason: `No data arrived within ${MEDIA_STALL_MS / 1000} seconds.`,
        })), MEDIA_STALL_MS);
    }

    private stopWatching(): void {
        this.settled = true;
        this.fetching.abort();
        clearTimeout(this.timer);
    }
}
