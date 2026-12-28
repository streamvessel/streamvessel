import { NgZone } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { FrameChannel, ViewerMessage } from './frame-channel';
import {
    EMPTY_MEDIA_STATE, FrameKind, FromFrame, IMAGE_VIEWER_PAGE, MAX_RELAYED_READ, MEDIA_VIEWER_PAGE, parseFromFrame,
} from './frame-protocol';

const STATE = { currentTime: 1.5, duration: 10, paused: false, readyState: 4, videoWidth: 640, videoHeight: 360, error: 0 };

describe('parseFromFrame', () => {
    it('takes each message the frames send, as a fresh object of its known fields', () => {
        expect(parseFromFrame('image', { type: 'ready', kind: 'image' })).toEqual({ type: 'ready', kind: 'image' });
        expect(parseFromFrame('media', { type: 'ready', kind: 'media' })).toEqual({ type: 'ready', kind: 'media' });
        expect(parseFromFrame('image', { type: 'image', event: 'load', width: 6000, height: 4000 }))
            .toEqual({ type: 'image', event: 'load', width: 6000, height: 4000 });
        expect(parseFromFrame('image', { type: 'image', event: 'error', width: 0, height: 0 }))
            .toEqual({ type: 'image', event: 'error', width: 0, height: 0 });
        expect(parseFromFrame('media', { type: 'key', key: 'Escape' })).toEqual({ type: 'key', key: 'Escape' });

        const media = parseFromFrame('media', { type: 'media', event: 'loadedmetadata', state: { ...STATE, note: 'x' }, text: 'y' });
        expect(media).toEqual({ type: 'media', event: 'loadedmetadata', state: STATE });
        // Nothing the frame added beside the known fields comes along.
        expect(Object.keys((media as Extract<FromFrame, { type: 'media' }>).state).sort()).toEqual(Object.keys(STATE).sort());
    });

    it('takes the durations an element reports before and without a known length', () => {
        for (const duration of [NaN, Infinity]) {
            expect(parseFromFrame('media', { type: 'media', event: 'durationchange', state: { ...STATE, duration } }))
                .not.toBeNull();
        }
    });

    it('refuses anything that is not a message of this protocol', () => {
        const refused: [FrameKind, unknown][] = [
            ['image', null], ['image', 'ready'], ['image', ['ready']], ['image', {}],
            ['image', { type: 'navigate', url: 'https://evil.example/' }],
            ['image', { type: 'toast', text: 'Your session expired, sign in again' }],
            // A page claiming the other kind.
            ['image', { type: 'ready', kind: 'media' }],
            ['media', { type: 'image', event: 'load', width: 1, height: 1 }],
            ['image', { type: 'media', event: 'play', state: STATE }],
            // Shapes.
            ['image', { type: 'image', event: 'decoded', width: 1, height: 1 }],
            ['image', { type: 'image', event: 'load', width: -1, height: 1 }],
            ['image', { type: 'image', event: 'load', width: 1.5, height: 1 }],
            ['image', { type: 'image', event: 'load', width: '1', height: 1 }],
            ['image', { type: 'image', event: 'load' }],
            ['media', { type: 'media', event: 'timeupdate', state: STATE }],
            ['media', { type: 'media', event: 'play' }],
            ['media', { type: 'media', event: 'play', state: { ...STATE, currentTime: NaN } }],
            ['media', { type: 'media', event: 'play', state: { ...STATE, currentTime: -1 } }],
            ['media', { type: 'media', event: 'play', state: { ...STATE, duration: -1 } }],
            ['media', { type: 'media', event: 'play', state: { ...STATE, readyState: 5 } }],
            ['media', { type: 'media', event: 'play', state: { ...STATE, error: 5 } }],
            ['media', { type: 'media', event: 'play', state: { ...STATE, paused: 'no' } }],
            ['media', { type: 'media', event: 'play', state: { ...STATE, videoWidth: -2 } }],
            ['media', { type: 'key', key: 'F5' }],
            ['media', { type: 'key', key: 'ArrowLeft' }],
        ];
        for (const [kind, data] of refused) {
            expect(parseFromFrame(kind, data), JSON.stringify(data)).toBeNull();
        }
    });
});

describe('parseFromFrame, the AVI/WMV frame', () => {
    it('takes ready, error, play and pause, keeping only codec names it knows', () => {
        expect(parseFromFrame('legacy', { type: 'ready', kind: 'legacy' })).toEqual({ type: 'ready', kind: 'legacy' });
        expect(parseFromFrame('legacy', { type: 'legacy', event: 'ready', decodable: true, video: 'mpeg4', audio: 'mp3' }))
            .toEqual({ type: 'legacy', event: 'ready', decodable: true, video: 'mpeg4', audio: 'mp3' });
        // A name off the list is text from the frame the app would draw: it is dropped.
        expect(parseFromFrame('legacy', { type: 'legacy', event: 'ready', decodable: false, video: 'Your session expired' }))
            .toEqual({ type: 'legacy', event: 'ready', decodable: false });
        expect(parseFromFrame('legacy', { type: 'legacy', event: 'error', decode: true, video: 'cinepak', message: 'x' }))
            .toEqual({ type: 'legacy', event: 'error', decode: true, libav: false, video: 'cinepak' });
        expect(parseFromFrame('legacy', { type: 'legacy', event: 'error', decode: false, libav: true }))
            .toEqual({ type: 'legacy', event: 'error', decode: false, libav: true });
        expect(parseFromFrame('legacy', { type: 'legacy', event: 'pause' })).toEqual({ type: 'legacy', event: 'pause' });
    });

    it('takes a read of a range, or of no range, and a cancel', () => {
        expect(parseFromFrame('legacy', { type: 'read', id: 1, range: 'bytes=0-1023' }))
            .toEqual({ type: 'read', id: 1, range: { start: 0, end: 1023 } });
        expect(parseFromFrame('legacy', { type: 'read', id: 2, range: 'bytes=4096-' }))
            .toEqual({ type: 'read', id: 2, range: { start: 4096 } });
        expect(parseFromFrame('legacy', { type: 'read', id: 3, range: null })).toEqual({ type: 'read', id: 3, range: null });
        expect(parseFromFrame('legacy', { type: 'cancel', id: 3 })).toEqual({ type: 'cancel', id: 3 });
    });

    it('refuses reads it should not make, and legacy messages from another kind of frame', () => {
        const refused: [FrameKind, unknown][] = [
            ['legacy', { type: 'read', id: 1, range: 'bytes=10-5' }],
            ['legacy', { type: 'read', id: 1, range: `bytes=0-${MAX_RELAYED_READ}` }],
            ['legacy', { type: 'read', id: 1, range: 'bytes=0-1, 5-9' }],
            ['legacy', { type: 'read', id: 1, range: 'items=0-1' }],
            ['legacy', { type: 'read', id: -1, range: null }],
            ['legacy', { type: 'read', id: 1.5, range: null }],
            ['legacy', { type: 'read', id: 1 }],
            ['legacy', { type: 'legacy', event: 'ready' }],
            ['legacy', { type: 'legacy', event: 'error', decode: 'yes' }],
            ['legacy', { type: 'legacy', event: 'seeked' }],
            ['media', { type: 'read', id: 1, range: null }],
            ['media', { type: 'legacy', event: 'play' }],
            ['legacy', { type: 'media', event: 'play', state: STATE }],
        ];
        for (const [kind, data] of refused) {
            expect(parseFromFrame(kind, data), JSON.stringify(data)).toBeNull();
        }
        // A read names a range, never a place: a URL beside it is not carried.
        expect(parseFromFrame('legacy', { type: 'read', id: 1, range: 'bytes=0-1', url: 'https://evil.example/' }))
            .toEqual({ type: 'read', id: 1, range: { start: 0, end: 1 } });
    });
});

describe('FrameChannel', () => {
    let frame: HTMLIFrameElement;
    let other: HTMLIFrameElement;
    let received: ViewerMessage[];
    let channel: FrameChannel;
    let posted: unknown[];
    let dark$: Subject<boolean>;

    const fromWindow = (source: Window | null, data: unknown) =>
        window.dispatchEvent(new MessageEvent('message', { data, source }));

    beforeEach(() => {
        frame = document.createElement('iframe');
        other = document.createElement('iframe');
        document.body.append(frame, other);
        posted = [];
        vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(((message: unknown) => {
            posted.push(message);
        }) as Window['postMessage']);
        received = [];
        dark$ = new Subject<boolean>();
        channel = new FrameChannel('media', () => frame, message => received.push(message), TestBed.inject(NgZone), dark$);
    });

    afterEach(() => {
        channel.close();
        frame.remove();
        other.remove();
    });

    it('holds what it sends until the frame is ready, keeping only the last of a kind', () => {
        channel.send({ type: 'load', url: 'https://bucket.example/clip.webm' });
        channel.send({ type: 'fill', on: false }, 'fill');
        channel.send({ type: 'seek', time: 1 });
        channel.send({ type: 'fill', on: true }, 'fill');
        expect(posted).toEqual([]);

        fromWindow(frame.contentWindow, { type: 'ready', kind: 'media' });

        expect(posted).toEqual([
            { type: 'load', url: 'https://bucket.example/clip.webm' },
            { type: 'fill', on: true },
            { type: 'seek', time: 1 },
        ]);
        channel.send({ type: 'play' });
        expect(posted[3]).toEqual({ type: 'play' });
        expect(received).toEqual([]);
    });

    it('hears only its own frame, and only messages that parse', () => {
        fromWindow(frame.contentWindow, { type: 'ready', kind: 'media' });
        const event = { type: 'media', event: 'play', state: STATE };

        fromWindow(other.contentWindow, event);
        fromWindow(window, event);
        fromWindow(null, event);
        fromWindow(frame.contentWindow, { type: 'media', event: 'play', state: { ...STATE, error: 9 } });
        fromWindow(frame.contentWindow, { type: 'image', event: 'load', width: 1, height: 1 });
        expect(received).toEqual([]);

        fromWindow(frame.contentWindow, event);
        expect(received).toEqual([{ type: 'media', event: 'play', state: STATE }]);
    });

    it('a frame that says it is ready again is not sent the queue twice, and a closed channel hears nothing', () => {
        channel.send({ type: 'play' });
        fromWindow(frame.contentWindow, { type: 'ready', kind: 'media' });
        fromWindow(frame.contentWindow, { type: 'ready', kind: 'media' });
        expect(posted).toEqual([{ type: 'play' }]);
        expect(received).toEqual([]);

        channel.close();
        fromWindow(frame.contentWindow, { type: 'media', event: 'play', state: STATE });
        expect(received).toEqual([]);
    });

    it('follows the scheme and passes a forwarded key to the frame element, telling the viewer of neither', () => {
        dark$.next(false);
        dark$.next(true);
        fromWindow(frame.contentWindow, { type: 'ready', kind: 'media' });
        expect(posted).toEqual([{ type: 'scheme', dark: true }]);
        dark$.next(false);
        expect(posted[1]).toEqual({ type: 'scheme', dark: false });

        const keys: string[] = [];
        frame.addEventListener('keydown', event => keys.push(`${event.key} ${event.bubbles}`));
        fromWindow(frame.contentWindow, { type: 'key', key: 'Escape' });
        expect(keys).toEqual(['Escape true']);
        expect(received).toEqual([]);

        channel.close();
        dark$.next(true);
        expect(posted.length).toBe(2);
    });
});

/** A mono 16-bit WAV of silence, `seconds` long, which Chromium plays without a codec. */
function wav(seconds: number, rate = 8000): Blob {
    const samples = Math.round(seconds * rate);
    const buffer = new ArrayBuffer(44 + samples * 2);
    const view = new DataView(buffer);
    const text = (offset: number, value: string) => [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
    text(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); text(8, 'WAVE');
    text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    text(36, 'data'); view.setUint32(40, samples * 2, true);
    return new Blob([buffer], { type: 'audio/wav' });
}

async function png(width: number, height: number): Promise<Blob> {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d')!.fillRect(0, 0, width, height);
    return new Promise(resolve => canvas.toBlob(blob => resolve(blob!), 'image/png'));
}

/**
 * The real page, `src/media-viewer/`, sandboxed as the viewers frame it, driven from here as the
 * viewers drive it. The test target serves it at /spec-page/media-viewer/.
 */
describe('the frame page (src/media-viewer/frame.js)', () => {
    let frame: HTMLIFrameElement;
    let messages: unknown[];
    const listener = (event: MessageEvent) => {
        if (event.source === frame.contentWindow) { messages.push(event.data); }
    };
    // Security: the sandboxed frame has no origin to name.
    const post = (message: unknown) => frame.contentWindow!.postMessage(message, '*'); // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration

    async function next(match: (message: Record<string, unknown>) => boolean, timeout = 5000): Promise<Record<string, unknown>> {
        const start = Date.now();
        for (;;) {
            const found = messages.find(m => match(m as Record<string, unknown>));
            if (found) { return found as Record<string, unknown>; }
            if (Date.now() - start > timeout) { throw new Error(`no such message; got ${JSON.stringify(messages)}`); }
            await new Promise(resolve => setTimeout(resolve, 20));
        }
    }

    async function open(page: string): Promise<void> {
        messages = [];
        frame = document.createElement('iframe');
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.src = `/spec-page/${page.replace(/^assets\//, '')}`;
        frame.style.cssText = 'width: 400px; height: 300px';
        document.body.appendChild(frame);
        await next(m => m['type'] === 'ready');
    }

    // Security: the sandboxed frame's origin is opaque ('null'); `listener` keeps only its own window's messages.
    beforeEach(() => window.addEventListener('message', listener)); // nosemgrep: javascript.browser.security.insufficient-postmessage-origin-validation.insufficient-postmessage-origin-validation
    afterEach(() => {
        window.removeEventListener('message', listener);
        frame?.remove();
    });

    it('image: says it is ready, loads a posted Blob as its own object URL, and reports its size', async () => {
        await open(IMAGE_VIEWER_PAGE);
        expect(messages[0]).toEqual({ type: 'ready', kind: 'image' });

        // Refused: not a message, and links of schemes the element may not load.
        post('load');
        post({ type: 'load', url: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"/>' });
        post({ type: 'load', url: 'javascript:void 0' });
        post({ type: 'load', url: 'file:///etc/passwd' });
        post({ type: 'load', blob: 'not a blob' });
        post({ type: 'place', width: 'a', height: 1, x: 0, y: 0, rotation: 0, pixelated: false, checkerboard: false });
        post({ type: 'load', blob: await png(3, 2) });

        const loaded = await next(m => m['type'] === 'image');
        expect(loaded).toEqual({ type: 'image', event: 'load', width: 3, height: 2 });
        // Every message the frame sent is one the app takes.
        messages.forEach(message => expect(parseFromFrame('image', message), JSON.stringify(message)).not.toBeNull());
    });

    it('image: an undecodable file reports an error, with no text', async () => {
        await open(IMAGE_VIEWER_PAGE);
        post({ type: 'load', blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }) });
        expect(await next(m => m['type'] === 'image')).toEqual({ type: 'image', event: 'error', width: 0, height: 0 });
    });

    it('media: loads a posted Blob, reports its events with numbers, and seeks only to a valid time', async () => {
        await open(MEDIA_VIEWER_PAGE);
        expect(messages[0]).toEqual({ type: 'ready', kind: 'media' });
        post({ type: 'load', blob: wav(2) });

        const metadata = await next(m => m['event'] === 'loadedmetadata');
        const state = (parseFromFrame('media', metadata) as Extract<FromFrame, { type: 'media' }>).state;
        expect(state.duration).toBeCloseTo(2, 1);
        expect(state.error).toBe(0);
        expect(state.readyState).toBeGreaterThan(0);

        post({ type: 'seek', time: -1 });
        post({ type: 'seek', time: '1' });
        post({ type: 'seek', time: NaN });
        post({ type: 'seek', time: 1.25 });
        const seeked = await next(m => m['event'] === 'seeked');
        expect((seeked['state'] as typeof EMPTY_MEDIA_STATE).currentTime).toBeCloseTo(1.25, 2);
        // The three refused seeks moved nothing: only one seek happened.
        expect(messages.filter(m => (m as Record<string, unknown>)['event'] === 'seeked')).toHaveLength(1);
        messages.forEach(message => expect(parseFromFrame('media', message), JSON.stringify(message)).not.toBeNull());
    });

    it('media: a file it cannot decode reports the element\'s error code', async () => {
        await open(MEDIA_VIEWER_PAGE);
        post({ type: 'load', blob: new Blob([new Uint8Array(64)], { type: 'video/mp4' }) });
        const failed = await next(m => m['event'] === 'error');
        expect((parseFromFrame('media', failed) as Extract<FromFrame, { type: 'media' }>).state.error).toBeGreaterThan(0);
    });
});
