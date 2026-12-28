import { Directive, EventEmitter, Input, OnDestroy, Output } from '@angular/core';
import { Observable, Subscription } from 'rxjs';
import { hostMedia, MediaLike } from './framed/host-media';

/** Asks storage for a fresh link to the same file. */
export type RenewLink = () => Observable<string>;

/**
 * Gives a `<video>` or `<audio>` a fresh link when the one it plays from stops working, and puts
 * it back where it was. A presigned link expires, and with an assumed role's credentials it can
 * expire well inside the hour it was signed for; the element keeps requesting ranges while it
 * plays and seeks, so the request after that fails.
 *
 * Only a network error is renewed: a file the browser cannot decode fails the same way on any
 * link. One renewal per failure: if the fresh link fails before it loads, the fault is not the
 * link's age, and the error stands: `gaveUp` says so, as it does when no fresh link could be had.
 * Without `renew` (a buffered file's object URL never expires) this does nothing.
 */
@Directive({
    // An iframe is a framed `<video>`: its events arrive on it, and it is driven through `media`.
    selector: 'video[appMediaRenewal], audio[appMediaRenewal], iframe[appFramedMedia][appMediaRenewal]',
    standalone: false
})
export class MediaRenewalDirective implements OnDestroy {
    @Input('appMediaRenewal') renew: RenewLink | undefined;

    /** A network failure renewal cannot cure: the element is left with its error. */
    @Output() readonly gaveUp = new EventEmitter<void>();

    private renewing = false;
    private renewal: Subscription;
    private readonly media: MediaLike;
    private readonly target: HTMLElement;

    constructor() {
        ({ target: this.target, media: this.media } = hostMedia());
        // On the element itself: once a source is chosen, a request that fails while it plays or
        // seeks is reported here, as MEDIA_ERR_NETWORK.
        this.target.addEventListener('error', this.onError);
        this.target.addEventListener('loadedmetadata', this.onLoaded);
    }

    ngOnDestroy(): void {
        this.renewal?.unsubscribe();
        this.target.removeEventListener('error', this.onError);
        this.target.removeEventListener('loadedmetadata', this.onLoaded);
    }

    private readonly onLoaded = (): void => {
        this.renewing = false;
    };

    private readonly onError = (): void => {
        if (!this.renew || this.media.error?.code !== MediaError.MEDIA_ERR_NETWORK) {
            return;
        }
        if (this.renewing) {
            this.gaveUp.emit();
            return;
        }
        this.renewing = true;
        const position = this.media.currentTime;
        const wasPlaying = !this.media.paused;
        this.renewal?.unsubscribe();
        this.renewal = this.renew().subscribe({
            next: url => this.resume(url, position, wasPlaying),
            // Renewal stays available: a link that could not be had now (a passing backend
            // error) may be had at the next failure, which Try again in the error state brings.
            error: () => {
                this.renewing = false;
                this.gaveUp.emit();
            },
        });
    };

    private resume(url: string, position: number, wasPlaying: boolean): void {
        this.target.addEventListener('loadedmetadata', () => {
            this.media.currentTime = position;
            if (wasPlaying) {
                void this.media.play().catch(() => undefined);
            }
        }, { once: true });
        this.media.src = url;
        this.media.load();
    }
}
