import type { MockedObject } from 'vitest';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { NgxFilesizeModule } from 'ngx-filesize';
import { BehaviorSubject, of } from 'rxjs';
import { AnalyticsService } from '../../../../../service/analytics.service';
import { ColorSchemeService } from '../../../../../service/color-scheme.service';
import { ViewerHost } from '../../../../storage-manager/file-actions/file-viewer/viewer-host';
import { spyObj } from '../../../../../../testing/spy-obj';
import { MediaPlayerComponent } from '../media-player/media-player.component';
import { MediaStateDirective } from '../media-state/media-state.directive';
import { MediaRenewalDirective } from '../media-renewal.directive';
import { ImageViewerComponent } from '../image-viewer/image-viewer.component';
import { LegacyVideoPlayerComponent } from '../legacy-video-player/legacy-video-player.component';
import { FRAMES_NATIVE_VIEWERS } from './frame-channel';
import { FullscreenToggleComponent } from './fullscreen-toggle.component';
import { FramedMediaDirective } from './framed-media.directive';
import { EMPTY_MEDIA_STATE, FramedMediaState, MAX_RELAYED_READS } from './frame-protocol';

/**
 * The viewers on desktop, where the element is in a sandboxed frame. The frame is stood
 * in for by messages from its window; `frame-protocol.spec.ts` runs the real page.
 */
let host: MockedObject<ViewerHost>;
let dark$: BehaviorSubject<boolean>;
let posted: unknown[];

function configure(declarations: unknown[]): void {
    host = spyObj<ViewerHost>('ViewerHost', ['setLoading', 'fail', 'describe', 'openAsText']);
    dark$ = new BehaviorSubject(true);
    TestBed.configureTestingModule({
        declarations: declarations as never[],
        imports: [NgxFilesizeModule],
        schemas: [NO_ERRORS_SCHEMA],
        providers: [
            { provide: DynamicDialogConfig, useValue: { data: {} } },
            { provide: ViewerHost, useValue: host },
            { provide: FRAMES_NATIVE_VIEWERS, useValue: true },
            { provide: ColorSchemeService, useValue: { dark$ } },
            { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService',
                ['trackVideoPlay', 'trackVideoPause', 'trackAudioPlay', 'trackAudioPause']) },
        ],
    });
}

/**
 * The frame element, its posts recorded from here on, and a way to speak as its window. The real
 * frame is sandboxed, so its window cannot be spied on: a same-origin window stands in for it.
 */
function frameOf(fixture: ComponentFixture<unknown>, testId: string) {
    const frame = fixture.nativeElement.querySelector(`[data-testid="${testId}"]`) as HTMLIFrameElement;
    const stand = document.createElement('iframe');
    document.body.appendChild(stand);
    stands.push(stand);
    const window$ = stand.contentWindow!;
    Object.defineProperty(frame, 'contentWindow', { configurable: true, get: () => window$ });
    posted = [];
    vi.spyOn(window$, 'postMessage').mockImplementation(((message: unknown) => {
        posted.push(message);
    }) as Window['postMessage']);
    const say = (data: unknown) => {
        window.dispatchEvent(new MessageEvent('message', { data, source: window$ }));
        fixture.detectChanges();
    };
    return { frame, say };
}

let stands: HTMLIFrameElement[] = [];
afterEach(() => {
    stands.forEach(stand => stand.remove());
    stands = [];
});

describe('MediaPlayerComponent, framed', () => {
    let fixture: ComponentFixture<MediaPlayerComponent>;
    const media = (event: string, state: Partial<FramedMediaState> = {}) =>
        ({ type: 'media', event, state: { ...EMPTY_MEDIA_STATE, ...state } });

    function create(name: string, data: Record<string, unknown> = {}): ReturnType<typeof frameOf> {
        const extension = name.slice(name.lastIndexOf('.') + 1);
        TestBed.overrideProvider(DynamicDialogConfig, {
            useValue: { data: { url: 'https://signed/' + name, event: { name, extension, size: 3_000_000 }, ...data } },
        });
        fixture = TestBed.createComponent(MediaPlayerComponent);
        fixture.detectChanges();
        return frameOf(fixture, 'media-viewer-frame');
    }

    beforeEach(() => configure([MediaPlayerComponent, MediaStateDirective, MediaRenewalDirective, FramedMediaDirective, FullscreenToggleComponent]));

    it('draws a sandboxed frame of scripts alone in place of the element', () => {
        const { frame } = create('clip.webm');
        expect(fixture.nativeElement.querySelector('video')).toBeNull();
        expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
        expect(frame.hasAttribute('allow')).toBe(false);
        expect(frame.getAttribute('src')).toContain('assets/media-viewer/media.html');
        expect(frame.getAttribute('title')).toBe('Video: clip.webm');
    });

    it('sends the link, its name, the layout and the scheme once the frame is ready', () => {
        const { say } = create('clip.webm');
        expect(posted).toEqual([]);
        say({ type: 'ready', kind: 'media' });
        expect(posted).toEqual(expect.arrayContaining([
            { type: 'load', url: 'https://signed/clip.webm' },
            { type: 'label', text: 'Video: clip.webm' },
            { type: 'fill', on: false },
            { type: 'scheme', dark: true },
        ]));
        dark$.next(false);
        expect(posted[posted.length - 1]).toEqual({ type: 'scheme', dark: false });
    });

    // The window's object URL belongs to the page's origin: the frame is handed the file instead.
    it('sends a file the window read whole as the Blob, not the page\'s object URL', () => {
        const blob = new Blob(['x'], { type: 'video/webm' });
        const { say } = create('clip.webm', { url: 'blob:page/1', blob });
        say({ type: 'ready', kind: 'media' });
        expect(posted).toContainEqual({ type: 'load', blob });
        expect(JSON.stringify(posted)).not.toContain('blob:page/1');
    });

    it('lowers the spinner at the metadata and turns into the card for a video with no picture', () => {
        const { say } = create('clip.webm');
        say({ type: 'ready', kind: 'media' });
        say(media('loadedmetadata', { videoWidth: 0, videoHeight: 0, duration: 125, readyState: 1 }));

        expect(host.setLoading).toHaveBeenLastCalledWith(false);
        expect(fixture.nativeElement.querySelector('[data-testid="audio-card"]')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="audio-card-duration"]').textContent.trim()).toBe('2:05');
        expect(posted[posted.length - 1]).toEqual({ type: 'fill', on: true });
    });

    it('fails with the window\'s error state when the frame reports a decode error', () => {
        const { say } = create('clip.mkv');
        say({ type: 'ready', kind: 'media' });
        say(media('error', { error: 3, readyState: 0 }));
        expect(host.fail).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ offersTab: true }));
    });

    it('ignores messages from anything but its frame, and ones that do not parse', () => {
        const { say } = create('clip.webm');
        say({ type: 'ready', kind: 'media' });
        window.dispatchEvent(new MessageEvent('message', { data: media('error', { error: 4 }), source: window }));
        say({ type: 'media', event: 'error', state: { ...EMPTY_MEDIA_STATE, error: 4 }, text: 'x' }); // parses: text dropped
        expect(host.fail).toHaveBeenCalledTimes(1);
        say({ type: 'media', event: 'error', state: { error: 4 } });
        expect(host.fail).toHaveBeenCalledTimes(1);
    });

    // Link renewal through the frame: a network failure asks for a fresh link, which the frame loads and
    // resumes from where it stopped.
    it('renews an expired link in the frame and resumes where it was', () => {
        const renew = vi.fn(() => of('https://signed/fresh'));
        const { say } = create('clip.webm', { renew });
        say({ type: 'ready', kind: 'media' });
        say(media('loadedmetadata', { videoWidth: 640, videoHeight: 360, duration: 60, readyState: 1 }));
        posted.length = 0;

        say(media('error', { error: 2, currentTime: 42, paused: false, readyState: 2 }));

        expect(renew).toHaveBeenCalledTimes(1);
        expect(host.fail).not.toHaveBeenCalled();
        expect(posted).toEqual([{ type: 'load', url: 'https://signed/fresh' }]);

        say(media('loadedmetadata', { videoWidth: 640, videoHeight: 360, duration: 60, readyState: 1 }));
        expect(posted).toEqual([
            { type: 'load', url: 'https://signed/fresh' }, { type: 'seek', time: 42 }, { type: 'play' },
        ]);
    });

    it('passes the frame\'s Escape to the window as a key on the frame element', () => {
        const { say, frame } = create('clip.webm');
        say({ type: 'ready', kind: 'media' });
        const keys: KeyboardEvent[] = [];
        const listener = (event: KeyboardEvent) => keys.push(event);
        document.addEventListener('keydown', listener);
        say({ type: 'key', key: 'Escape' });
        say({ type: 'key', key: 'ArrowRight' });
        document.removeEventListener('keydown', listener);
        expect(keys.map(event => [event.key, event.target])).toEqual([['Escape', frame]]);
    });

    it('offers the app\'s own full screen for a video, never the card', () => {
        const { say } = create('clip.webm');
        const button = () => fixture.nativeElement.querySelector('[data-testid="media-viewer-fullscreen"]');
        if (document.fullscreenEnabled) {
            expect(button()).not.toBeNull();
        }
        say({ type: 'ready', kind: 'media' });
        say(media('loadedmetadata', { videoWidth: 0, videoHeight: 0, duration: 5, readyState: 1 }));
        expect(button()).toBeNull();
    });
});

describe('ImageViewerComponent, framed', () => {
    let fixture: ComponentFixture<ImageViewerComponent>;
    let area: HTMLElement;

    function create(name: string, data: Record<string, unknown> = {}): ReturnType<typeof frameOf> {
        const extension = name.slice(name.lastIndexOf('.') + 1);
        TestBed.overrideProvider(DynamicDialogConfig, {
            useValue: { data: { url: 'https://signed/' + name, event: { name, extension, key: 'pics/' + name }, ...data } },
        });
        fixture = TestBed.createComponent(ImageViewerComponent);
        area.appendChild(fixture.nativeElement);
        fixture.detectChanges();
        return frameOf(fixture, 'image-viewer-frame');
    }

    beforeEach(() => {
        area = document.createElement('div');
        area.style.cssText = 'width: 1000px; height: 600px; display: flex; flex-direction: column;';
        document.body.appendChild(area);
        configure([ImageViewerComponent]);
    });

    afterEach(() => area.remove());

    it('draws a sandboxed frame under the stage, which takes no pointer events', () => {
        const { frame } = create('photo.jpg');
        expect(fixture.nativeElement.querySelector('img')).toBeNull();
        expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
        expect(frame.hasAttribute('allow')).toBe(false);
        expect(frame.getAttribute('src')).toContain('assets/media-viewer/image.html');
        expect(getComputedStyle(frame).pointerEvents).toBe('none');
        expect(frame.parentElement!.dataset['testid']).toBe('image-stage');
    });

    it('loads the link, then places the image by the size the frame reports', () => {
        const { say } = create('photo.jpg');
        say({ type: 'ready', kind: 'image' });
        expect(posted).toEqual(expect.arrayContaining([
            { type: 'load', url: 'https://signed/photo.jpg' }, { type: 'label', text: 'photo.jpg' },
        ]));

        say({ type: 'image', event: 'load', width: 2000, height: 1200 });

        expect(host.describe).toHaveBeenCalledWith('2000 × 1200');
        expect(host.setLoading).toHaveBeenLastCalledWith(false);
        // Fitted to the 1000 × 600 stage: half size, centred.
        expect(posted[posted.length - 1]).toEqual({ type: 'place', width: 1000, height: 600, x: 0, y: 0,
            rotation: 0, pixelated: false, checkerboard: false });

        fixture.componentInstance.rotateClockwise();
        expect(posted[posted.length - 1]).toEqual(expect.objectContaining({ type: 'place', rotation: 90 }));
        expect(fixture.nativeElement.querySelector('[data-testid="image-toolbar"]')).not.toBeNull();
    });

    it('sends a file the window read whole as the Blob', () => {
        const blob = new Blob(['x'], { type: 'image/png' });
        const { say } = create('clear.png', { url: 'blob:page/2', blob });
        say({ type: 'ready', kind: 'image' });
        expect(posted).toContainEqual({ type: 'load', blob });
    });

    it('renews an expired link once, then shows the window\'s error state', () => {
        const renew = vi.fn(() => of('https://signed/fresh'));
        const { say } = create('photo.jpg', { renew });
        say({ type: 'ready', kind: 'image' });
        say({ type: 'image', event: 'error', width: 0, height: 0 });
        expect(renew).toHaveBeenCalledTimes(1);
        expect(posted).toContainEqual({ type: 'load', url: 'https://signed/fresh' });
        expect(host.fail).not.toHaveBeenCalled();

        say({ type: 'image', event: 'error', width: 0, height: 0 });
        expect(host.fail).toHaveBeenCalledTimes(1);
    });

    it('ignores a load the frame did not send', () => {
        create('photo.jpg');
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'image', event: 'load', width: 5, height: 5 }, source: window }));
        expect(host.describe).not.toHaveBeenCalled();
    });
});

describe('LegacyVideoPlayerComponent, framed', () => {
    let fixture: ComponentFixture<LegacyVideoPlayerComponent>;
    let fetches: { url: string; range: string | null }[];
    let answers: (Response | Error)[];

    function create(data: Record<string, unknown> = {}): ReturnType<typeof frameOf> {
        TestBed.overrideProvider(DynamicDialogConfig, {
            useValue: { data: { url: 'https://signed/clip.avi?sig=1', event: { name: 'clip.avi', extension: 'avi' }, ...data } },
        });
        fixture = TestBed.createComponent(LegacyVideoPlayerComponent);
        fixture.detectChanges();
        return frameOf(fixture, 'legacy-video-frame');
    }

    /** Lets the relay's fetch, body read and reply run. */
    const settle = async () => {
        for (let i = 0; i < 10; i++) { await Promise.resolve(); }
        await new Promise(resolve => setTimeout(resolve));
        fixture.detectChanges();
    };
    const bytes = () => posted.filter(m => (m as { type: string }).type === 'bytes') as Record<string, unknown>[];

    beforeEach(() => {
        configure([LegacyVideoPlayerComponent, FullscreenToggleComponent]);
        fetches = [];
        answers = [];
        vi.spyOn(window, 'fetch').mockImplementation((async (url: string, init: RequestInit) => {
            fetches.push({ url, range: new Headers(init?.headers).get('Range') });
            const answer = answers.shift() ?? new Response(new Uint8Array([1, 2, 3]), {
                status: 206, headers: { 'Content-Range': 'bytes 0-2/100', 'Content-Length': '3', 'Content-Type': 'video/x-msvideo' },
            });
            if (answer instanceof Error) { throw answer; }
            return answer;
        }) as typeof fetch);
    });

    it('draws a sandboxed frame of scripts alone, and never puts the player in the page', () => {
        const { frame } = create();
        expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
        expect(frame.hasAttribute('allow')).toBe(false);
        expect(frame.getAttribute('src')).toContain('assets/media-viewer/legacy.html');
        expect(fixture.nativeElement.querySelector('avbridge-player')).toBeNull();
    });

    it('tells the frame to ask for its reads, by the file\'s name and never the link', () => {
        const { say } = create();
        say({ type: 'ready', kind: 'legacy' });
        expect(posted).toContainEqual({ type: 'load', relayed: true, name: 'clip.avi', label: 'Video: clip.avi' });
        expect(JSON.stringify(posted)).not.toContain('sig=1');
    });

    it('hands a file read whole over as its Blob', () => {
        const blob = new Blob(['avi'], { type: 'video/x-msvideo' });
        const { say } = create({ url: 'blob:page/1', blob });
        say({ type: 'ready', kind: 'legacy' });
        expect(posted).toContainEqual({ type: 'load', blob, label: 'Video: clip.avi' });
    });

    it('answers a read with that range of the link, its headers and bytes', async () => {
        const { say } = create();
        say({ type: 'ready', kind: 'legacy' });
        say({ type: 'read', id: 7, range: 'bytes=0-2' });
        await settle();

        expect(fetches).toEqual([{ url: 'https://signed/clip.avi?sig=1', range: 'bytes=0-2' }]);
        expect(vi.mocked(window.fetch).mock.calls[0][1]).toEqual(expect.objectContaining({ credentials: 'omit' }));
        const [answer] = bytes();
        expect(answer).toEqual(expect.objectContaining({
            type: 'bytes', id: 7, status: 206,
            headers: { 'content-range': 'bytes 0-2/100', 'content-length': '3', 'content-type': 'video/x-msvideo' },
        }));
        expect(answer['body']).toEqual(expect.any(ReadableStream));
        expect(new Uint8Array(await new Response(answer['body'] as ReadableStream).arrayBuffer()))
            .toEqual(new Uint8Array([1, 2, 3]));
    });

    // mediabunny streams with bytes=N- and cancels once it has enough: the page must not read the
    // rest of the file first, and the frame's cancel must reach the fetch.
    it('hands over an open-ended read as it streams, and cancels the fetch when the frame cancels', async () => {
        let pulled = 0;
        let cancelled = false;
        const endless = new ReadableStream<Uint8Array>({
            pull: controller => { pulled++; controller.enqueue(new Uint8Array(1024)); },
            cancel: () => { cancelled = true; },
        }, { highWaterMark: 0 });
        answers.push(new Response(endless, { status: 206, headers: { 'Content-Range': 'bytes 100-999999999/1000000000' } }));
        const { say } = create();
        say({ type: 'ready', kind: 'legacy' });
        say({ type: 'read', id: 1, range: 'bytes=100-' });
        await settle();

        const [answer] = bytes();
        expect(answer['status']).toBe(206);
        expect(pulled, 'nothing is read before the frame asks').toBeLessThan(3);
        const reader = (answer['body'] as ReadableStream<Uint8Array>).getReader();
        expect((await reader.read()).value?.byteLength).toBe(1024);
        await reader.cancel();
        expect(cancelled).toBe(true);
    });

    it('refuses reads past the cap, and frees a slot once a read ends', async () => {
        vi.mocked(window.fetch).mockImplementation((async () => new Response(new ReadableStream(), { status: 206 })) as typeof fetch);
        const { say } = create();
        say({ type: 'ready', kind: 'legacy' });
        for (let id = 1; id <= MAX_RELAYED_READS + 1; id++) {
            say({ type: 'read', id, range: 'bytes=0-' });
        }
        await settle();
        const refused = bytes().filter(b => b['failed']);
        expect(refused.map(b => b['id'])).toEqual([MAX_RELAYED_READS + 1]);

        await (bytes().find(b => b['id'] === 1)!['body'] as ReadableStream).cancel();
        say({ type: 'read', id: 99, range: 'bytes=0-' });
        await settle();
        expect(bytes().find(b => b['id'] === 99)?.['failed']).toBeUndefined();
    });

    // Link renewal through the relay: the frame never sees the expired link fail.
    it('renews a link the storage refuses as expired, once for reads that meet it together, and reads again', async () => {
        const renew = vi.fn(() => of('https://signed/clip.avi?sig=2'));
        const { say } = create({ renew });
        say({ type: 'ready', kind: 'legacy' });
        answers.push(new Response(null, { status: 403 }), new Response(null, { status: 403 }));
        say({ type: 'read', id: 1, range: 'bytes=0-2' });
        say({ type: 'read', id: 2, range: 'bytes=3-5' });
        await settle();
        await settle();

        expect(renew).toHaveBeenCalledTimes(1);
        expect(fetches.map(f => f.url)).toEqual([
            'https://signed/clip.avi?sig=1', 'https://signed/clip.avi?sig=1',
            'https://signed/clip.avi?sig=2', 'https://signed/clip.avi?sig=2',
        ]);
        expect(bytes().map(b => [b['id'], b['status']]).sort()).toEqual([[1, 206], [2, 206]]);
    });

    it('fails a read the browser refused, and says the video could not be read when the player gives up', async () => {
        const { say } = create();
        say({ type: 'ready', kind: 'legacy' });
        answers.push(new TypeError('Failed to fetch'));
        say({ type: 'read', id: 1, range: 'bytes=0-2' });
        await settle();
        expect(bytes()).toEqual([{ type: 'bytes', id: 1, failed: true }]);

        say({ type: 'legacy', event: 'error', decode: false });
        expect(host.fail).toHaveBeenCalledWith("The video couldn't be read. Download it to watch, or try again.",
            expect.objectContaining({ browserRead: true }));
    });

    it('refuses a codec it cannot decode by name, and never names one off the list', () => {
        const { say } = create();
        say({ type: 'ready', kind: 'legacy' });
        say({ type: 'legacy', event: 'ready', decodable: false, video: 'cinepak', audio: 'Sign in again at evil.example' });
        expect(host.fail).toHaveBeenCalledWith("This video is in a format the player can't decode (cinepak). Download it to watch.",
            expect.anything());
    });

    it('says the player did not load when libav did not, and lifts the spinner when it is ready', () => {
        const { say } = create();
        say({ type: 'ready', kind: 'legacy' });
        say({ type: 'legacy', event: 'ready', decodable: true, video: 'mpeg4' });
        expect(host.setLoading).toHaveBeenLastCalledWith(false);
        say({ type: 'legacy', event: 'error', decode: false, libav: true });
        expect(host.fail).toHaveBeenCalledWith("The video player couldn't load. Download the file to watch it.", expect.anything());
    });

    it('stops a read the frame cancels', async () => {
        let signal: AbortSignal | undefined;
        vi.mocked(window.fetch).mockImplementation(((_: string, init: RequestInit) => {
            signal = init.signal ?? undefined;
            return new Promise(() => undefined);
        }) as typeof fetch);
        const { say } = create();
        say({ type: 'ready', kind: 'legacy' });
        say({ type: 'read', id: 4, range: 'bytes=0-' });
        say({ type: 'cancel', id: 4 });
        expect(signal?.aborted).toBe(true);
    });
});
