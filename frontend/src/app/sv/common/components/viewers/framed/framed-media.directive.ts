import { Directive, ElementRef, Input, NgZone, OnChanges, OnDestroy, inject } from '@angular/core';
import { ColorSchemeService } from '../../../../../service/color-scheme.service';
import { FrameChannel, ViewerMessage } from './frame-channel';
import { EMPTY_MEDIA_STATE, FramedMediaState, FrameSource } from './frame-protocol';

/**
 * What the media directives read of the element they serve: a `<video>` in the page, or the
 * stand-in a framed one is driven through (`FramedMedia`).
 */
export interface MediaLike {
    readonly error: Pick<MediaError, 'code'> | null;
    readonly readyState: number;
    currentTime: number;
    readonly paused: boolean;
    readonly duration: number;
    readonly videoWidth: number;
    readonly videoHeight: number;
    src: string;
    load(): void;
    play(): Promise<void>;
}

/**
 * The `<video>` in a sandboxed frame, as the player and its directives see it: the state the frame
 * last reported, and the frame asked to load, seek or play. Its events arrive on the `<iframe>`
 * element itself (`FramedMediaDirective`), so the directives' listeners are the ones they would
 * add to a `<video>`.
 */
export class FramedMedia implements MediaLike {
    private state: FramedMediaState = { ...EMPTY_MEDIA_STATE };

    constructor(private readonly channel: Pick<FrameChannel, 'send'>) {}

    get error(): Pick<MediaError, 'code'> | null { return this.state.error ? { code: this.state.error } : null; }
    get readyState(): number { return this.state.readyState; }
    get paused(): boolean { return this.state.paused; }
    get duration(): number { return this.state.duration; }
    get videoWidth(): number { return this.state.videoWidth; }
    get videoHeight(): number { return this.state.videoHeight; }

    get currentTime(): number { return this.state.currentTime; }
    set currentTime(time: number) {
        this.state = { ...this.state, currentTime: time };
        this.channel.send({ type: 'seek', time });
    }

    /** The link last loaded; a renewal sets a fresh one, then calls `load`. Empty for a Blob. */
    src = '';

    load(): void {
        if (this.src) {
            this.channel.send({ type: 'load', url: this.src });
        }
    }

    loadSource(source: FrameSource): void {
        if ('url' in source) {
            this.src = source.url;
            this.load();
        } else {
            this.src = '';
            this.channel.send({ type: 'load', blob: source.blob });
        }
    }

    play(): Promise<void> {
        this.channel.send({ type: 'play' });
        return Promise.resolve();
    }

    /** From the frame, already parsed. */
    report(state: FramedMediaState): void {
        this.state = state;
    }
}

/**
 * Drives the `<video>` of `src/media-viewer/media.html` from the `<iframe>` it is placed on.
 * Each event the frame reports is dispatched on the iframe element, after the state it came with
 * is taken, so `MediaStateDirective`, `MediaRenewalDirective` and the template's `(play)` hear it
 * as they would from a `<video>`; they read the element through `media`. The listener runs
 * outside the zone and a dispatched event runs each handler in the zone it was added in, as a
 * browser event does.
 */
@Directive({
    selector: 'iframe[appFramedMedia]',
    exportAs: 'appFramedMedia',
    standalone: false,
})
export class FramedMediaDirective implements OnChanges, OnDestroy {
    /** The link or the whole file to play. */
    @Input('appFramedMedia') source: FrameSource | undefined;
    /** The element's accessible name. */
    @Input() label = '';
    /** Fill the frame (the audio card's strip) rather than fit a picture into it. */
    @Input() fill = false;

    private readonly element = inject<ElementRef<HTMLIFrameElement>>(ElementRef).nativeElement;
    private readonly channel = new FrameChannel('media', () => this.element, message => this.receive(message),
        inject(NgZone), inject(ColorSchemeService).dark$);
    readonly media = new FramedMedia(this.channel);
    private loadedSource: FrameSource | undefined;

    ngOnChanges(): void {
        if (this.source && this.source !== this.loadedSource) {
            this.loadedSource = this.source;
            this.media.loadSource(this.source);
        }
        this.channel.send({ type: 'label', text: this.label }, 'label');
        this.channel.send({ type: 'fill', on: this.fill }, 'fill');
    }

    ngOnDestroy(): void {
        this.channel.close();
    }

    private receive(message: ViewerMessage): void {
        if (message.type === 'media') {
            this.media.report(message.state);
            this.element.dispatchEvent(new Event(message.event));
        }
    }
}
