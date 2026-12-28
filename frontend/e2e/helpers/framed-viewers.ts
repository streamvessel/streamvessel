import { expect, type ElectronApplication, type Frame, type Page } from '@playwright/test';

/**
 * The desktop image and media viewer pages, framed in the app's own window exactly as the
 * viewers frame them, with no storage behind them: the page hands each frame a picture or a WAV it
 * makes on the spot, as a viewer hands it a file read whole. So it runs wherever the app does,
 * the installed app on Windows and the AppImage included, with no MiniStack.
 *
 * It holds the frames to what spike 1 measured on an unpackaged Linux build: a renderer
 * process of their own, no `electronAPI`, `require` or `ipcRenderer`, an opaque origin that cannot
 * reach the page; and to no permission (notifications, the microphone), which Electron would grant. And the media frame's element plays from its own object URL and seeks.
 */

const ORIGIN = 'sv-viewer://pdf';
const PAGES = { image: `${ORIGIN}/assets/media-viewer/image.html`, media: `${ORIGIN}/assets/media-viewer/media.html` };

/** What the page saw each frame report, by the protocol's own messages. */
interface Reported {
    image: { width: number; height: number };
    media: { duration: number; seekedTo: number };
}

/** Frames both pages in `page`, drives them as the viewers do, and returns what they reported. */
function frameAndDrive(page: Page): Promise<Reported> {
    return page.evaluate(async pages => {
        const frameOf = (src: string) => {
            const frame = document.createElement('iframe');
            frame.setAttribute('sandbox', 'allow-scripts');
            frame.setAttribute('data-framed-viewer-probe', '');
            frame.style.cssText = 'position: fixed; right: 0; bottom: 0; width: 320px; height: 180px; border: 0';
            frame.src = src;
            return frame;
        };
        const next = (frame: HTMLIFrameElement, match: (data: Record<string, unknown>) => boolean) =>
            new Promise<Record<string, unknown>>((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error(`no answer from ${frame.src}`)), 20_000);
                const listener = (event: MessageEvent) => {
                    if (event.source === frame.contentWindow && match(event.data)) {
                        clearTimeout(timer);
                        window.removeEventListener('message', listener);
                        resolve(event.data);
                    }
                };
                // Security: `listener` keeps only the probed frame's own messages (event.source).
                window.addEventListener('message', listener); // nosemgrep: javascript.browser.security.insufficient-postmessage-origin-validation.insufficient-postmessage-origin-validation
            });
        // Security: a probe of our own sandboxed page, whose origin is opaque.
        const post = (frame: HTMLIFrameElement, message: unknown) => frame.contentWindow!.postMessage(message, '*'); // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration

        const picture = await new Promise<Blob>(resolve => {
            const canvas = document.createElement('canvas');
            canvas.width = 3;
            canvas.height = 2;
            canvas.getContext('2d')!.fillRect(0, 0, 3, 2);
            canvas.toBlob(blob => resolve(blob!), 'image/png');
        });
        // Two seconds of 16-bit mono silence: a WAV plays without a codec.
        const rate = 8000;
        const samples = rate * 2;
        const wav = new DataView(new ArrayBuffer(44 + samples * 2));
        const text = (at: number, value: string) => [...value].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
        text(0, 'RIFF'); wav.setUint32(4, 36 + samples * 2, true); text(8, 'WAVE'); text(12, 'fmt ');
        wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
        wav.setUint32(24, rate, true); wav.setUint32(28, rate * 2, true); wav.setUint16(32, 2, true);
        wav.setUint16(34, 16, true); text(36, 'data'); wav.setUint32(40, samples * 2, true);

        const image = frameOf(pages.image);
        const media = frameOf(pages.media);
        const ready = [next(image, d => d['type'] === 'ready'), next(media, d => d['type'] === 'ready')];
        document.body.append(image, media);
        await Promise.all(ready);

        const loaded = next(image, d => d['type'] === 'image');
        post(image, { type: 'load', blob: picture });
        const shown = await loaded;
        if (shown['event'] !== 'load') { throw new Error(`the image frame reported ${String(shown['event'])}`); }

        const metadata = next(media, d => d['event'] === 'loadedmetadata' || d['event'] === 'error');
        post(media, { type: 'load', blob: new Blob([wav.buffer], { type: 'audio/wav' }) });
        const played = await metadata;
        if (played['event'] !== 'loadedmetadata') { throw new Error('the media frame could not load its file'); }
        const seeked = next(media, d => d['event'] === 'seeked');
        post(media, { type: 'seek', time: 1.25 });
        const after = await seeked;
        return {
            image: { width: Number(shown['width']), height: Number(shown['height']) },
            media: {
                duration: Number((played['state'] as Record<string, unknown>)['duration']),
                seekedTo: Number((after['state'] as Record<string, unknown>)['currentTime']),
            },
        };
    }, PAGES);
}

/** What a frame itself can reach of the bridge, the page and the permissions a file could ask for. */
export function frameReachOf(frame: Frame) {
    return frame.evaluate(async () => {
        const w = window as unknown as Record<string, unknown>;
        let parentDocument: string;
        try {
            parentDocument = String(window.parent.document.title);
        } catch (error) {
            parentDocument = `refused: ${(error as Error).name}`;
        }
        // Electron grants every permission unless the app refuses it (frame-permissions.ts).
        const notifications = await Notification.requestPermission();
        const microphone = await navigator.mediaDevices.getUserMedia({ audio: true })
            .then(stream => { stream.getTracks().forEach(track => track.stop()); return 'granted'; },
                (error: Error) => `refused: ${error.name}`);
        return {
            electronAPI: typeof w['electronAPI'], require: typeof w['require'], ipcRenderer: typeof w['ipcRenderer'],
            origin: window.origin, parentDocument, notifications, microphone,
        };
    });
}

/** A frame with no bridge, no way into the page, and no permission. */
export function expectFrameIsolated(found: Awaited<ReturnType<typeof frameReachOf>>, label: string): void {
    expect.soft(found.electronAPI, `${label}: the preload bridge is the main frame's alone`).toBe('undefined');
    expect.soft(found.require, label).toBe('undefined');
    expect.soft(found.ipcRenderer, label).toBe('undefined');
    expect.soft(found.origin, `${label}: an opaque origin`).toBe('null');
    expect.soft(found.parentDocument, label).toBe('refused: SecurityError');
    expect.soft(found.notifications, `${label}: no notifications`).toBe('denied');
    expect.soft(found.microphone, `${label}: no microphone`).toMatch(/^refused/);
}

/** The renderer process of the window's main frame and of each media-viewer frame in it. */
export function viewerProcesses(app: ElectronApplication): Promise<{ main: number; frames: { url: string; processId: number }[] }> {
    return app.evaluate(({ BrowserWindow }, origin) => {
        const main = BrowserWindow.getAllWindows()[0].webContents.mainFrame;
        return {
            main: main.processId,
            frames: main.framesInSubtree
                .filter(frame => frame.url.startsWith(`${origin}/assets/media-viewer/`))
                .map(frame => ({ url: frame.url, processId: frame.processId })),
        };
    }, ORIGIN);
}

/**
 * Frames the image and media pages in the app's window and asserts each is isolated and works.
 * Returns the process readings, for a test to attach to its report.
 */
export async function expectViewerFramesIsolated(app: ElectronApplication, page: Page) {
    expect(await page.evaluate(() => typeof (window as unknown as { electronAPI?: unknown }).electronAPI),
        'the page itself holds the bridge, so the probe tells the two apart').toBe('object');

    const reported = await frameAndDrive(page);
    expect.soft(reported.image, 'the image frame decodes the picture it is handed').toEqual({ width: 3, height: 2 });
    expect.soft(reported.media.duration).toBeCloseTo(2, 1);
    expect.soft(reported.media.seekedTo, 'the media frame seeks').toBeCloseTo(1.25, 2);

    for (const url of Object.values(PAGES)) {
        const frame = page.frames().find(f => f.url() === url);
        expect(frame, `${url} is framed`).toBeDefined();
        expectFrameIsolated(await frameReachOf(frame!), url);
    }

    const readings = await viewerProcesses(app);
    expect(readings.frames).toHaveLength(2);
    for (const frame of readings.frames) {
        expect.soft(frame.processId, `${frame.url} has a renderer of its own`).not.toBe(readings.main);
    }

    await page.evaluate(() => document.querySelectorAll('[data-framed-viewer-probe]').forEach(frame => frame.remove()));
    return readings;
}
