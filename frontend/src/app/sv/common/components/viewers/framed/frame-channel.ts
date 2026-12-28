import { InjectionToken, NgZone } from '@angular/core';
import { Observable, Subscription } from 'rxjs';
import { desktopApp } from '../../../../../service/target';
import { FORWARDED_KEYS, FrameKind, FromFrame, oneOf, parseFromFrame, ToFrame } from './frame-protocol';

/**
 * Whether the image and media viewers draw their element in a sandboxed frame. Desktop only:
 * there a decoder exploit in the page would hold `electronAPI`. Web and the extension
 * keep the element in the page. A token so specs can take either path.
 */
export const FRAMES_NATIVE_VIEWERS = new InjectionToken<boolean>('FRAMES_NATIVE_VIEWERS', {
    providedIn: 'root',
    factory: () => desktopApp(),
});

/**
 * Presses a key a frame forwarded on the frame element, where the viewer window's document listener
 * takes it as its own. A key pressed inside a frame never reaches the app's page by itself. The key
 * comes from the frame, so only those in `FORWARDED_KEYS` pass.
 */
export function pressForwardedKey(frame: HTMLIFrameElement | null | undefined, key: unknown): void {
    if (oneOf(FORWARDED_KEYS, key)) {
        frame?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
}

/** What a frame says that its viewer answers: `ready` and `key` are the channel's own. */
export type ViewerMessage = Exclude<FromFrame, { type: 'ready' } | { type: 'key' }>;

/**
 * One viewer's conversation with its frame. It listens outside the Angular zone (a video's
 * frame reports progress many times a second), takes a message only from that frame's own
 * window and only once it parses, and holds what it is asked to send until the frame says it is
 * ready, so a viewer can send as soon as it knows something. It sends the app's scheme now and
 * on every change, so the frame paints no light backdrop, and passes a key the frame forwards to
 * the viewer window's document listener, as a key pressed on the frame element.
 */
export class FrameChannel {
    private ready = false;
    private readonly queue: { message: ToFrame; latest?: string; transfer?: Transferable[] }[] = [];
    private readonly listener = (event: MessageEvent) => this.receive(event);
    private readonly scheme: Subscription;

    constructor(
        private readonly kind: FrameKind,
        private readonly frame: () => HTMLIFrameElement | null | undefined,
        private readonly onMessage: (message: ViewerMessage) => void,
        zone: NgZone,
        dark$: Observable<boolean>,
    ) {
        zone.runOutsideAngular(() => window.addEventListener('message', this.listener));
        this.scheme = dark$.subscribe(dark => this.send({ type: 'scheme', dark }, 'scheme'));
    }

    /**
     * Sends `message`, or keeps it for when the frame is ready. A message with a `latest` key
     * replaces the one waiting under the same key, since only the last placement or label counts.
     * `transfer` moves buffers to the frame rather than copying them (a relayed read's bytes).
     */
    send(message: ToFrame, latest?: string, transfer?: Transferable[]): void {
        if (this.ready) {
            this.post(message, transfer);
            return;
        }
        const waiting = latest ? this.queue.findIndex(entry => entry.latest === latest) : -1;
        if (waiting >= 0) {
            this.queue[waiting] = { message, latest, transfer };
        } else {
            this.queue.push({ message, latest, transfer });
        }
    }

    close(): void {
        window.removeEventListener('message', this.listener);
        this.scheme.unsubscribe();
        this.queue.length = 0;
    }

    private receive(event: MessageEvent): void {
        const target = this.frame()?.contentWindow;
        if (!target || event.source !== target) { return; }
        const message = parseFromFrame(this.kind, event.data);
        if (!message) { return; }
        if (message.type === 'ready') {
            // Once: the page never navigates, so a second ready is not the page the queue was for.
            if (!this.ready) {
                this.ready = true;
                this.queue.splice(0).forEach(entry => this.post(entry.message, entry.transfer));
            }
            return;
        }
        if (message.type === 'key') {
            pressForwardedKey(this.frame(), message.key);
            return;
        }
        this.onMessage(message);
    }

    private post(message: ToFrame, transfer: Transferable[] = []): void {
        // Security: the frame is sandboxed, so it has no origin to name; what it sends back is
        // checked by `event.source` and parsed (frame-protocol.ts).
        this.frame()?.contentWindow?.postMessage(message, '*', transfer); // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
    }
}
