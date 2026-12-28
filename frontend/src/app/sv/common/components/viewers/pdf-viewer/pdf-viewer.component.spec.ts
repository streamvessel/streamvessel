import type { Mock, MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { TooltipModule } from 'primeng/tooltip';
import { ViewerHost } from '../../../../storage-manager/file-actions/file-viewer/viewer-host';
import { environment } from '../../../../../../environments/environment';
import { PDFJS_CODE, PdfViewerComponent, pdfAssetPath, PDF_VIEWER_PAGE } from './pdf-viewer.component';
import { sandboxedViewerPage } from '../sandboxed-frame-fetch';
import { KeyValueStorage } from '../../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../../service/runtime/testing/fake-key-value-storage';
import { spyObj } from '../../../../../../testing/spy-obj';

describe('PdfViewerComponent', () => {
    const PDF = 'https://bucket.example/file.pdf?X-Amz-Signature=abc';
    let fixture: ComponentFixture<PdfViewerComponent>;
    let component: PdfViewerComponent;
    let fetchSpy: Mock;
    let frameWindow: {
        postMessage: Mock;
    };
    let host: MockedObject<ViewerHost>;

    /** Response bodies resolve on real tasks, so fakeAsync cannot flush them. */
    async function settle(): Promise<void> {
        for (let i = 0; i < 5; i++) {
            await new Promise(resolve => setTimeout(resolve));
        }
    }

    function respond(body: BodyInit, status = 200): Promise<Response> {
        return Promise.resolve(new Response(body, { status }));
    }

    /** What the frame would post; the real frame is cross-origin, so its window is stood in for. */
    function fromFrame(data: unknown, source: unknown = frameWindow): void {
        (component as any).onMessage({ source, data } as MessageEvent);
    }

    beforeEach(() => {
        fetchSpy = vi.spyOn(window, 'fetch').mockImplementation((input: RequestInfo | URL) => {
            const url = String(input);
            if (url === PDF) {
                return respond(new Uint8Array([0x25, 0x50, 0x44, 0x46]));
            }
            if (url.endsWith('.mjs')) {
                return respond(`// ${url.split('/').pop()}`);
            }
            if (url.endsWith('/assets/pdfjs/standard_fonts/FoxitSans.pfb')) {
                return respond(new Uint8Array([1, 2, 3]));
            }
            return respond('', 404);
        });
        host = spyObj<ViewerHost>('ViewerHost', ['setLoading', 'fail', 'setImmersive']);
        TestBed.configureTestingModule({
            declarations: [PdfViewerComponent],
            imports: [TooltipModule],
            providers: [
                { provide: DynamicDialogConfig, useValue: { data: { url: PDF } } },
                { provide: ViewerHost, useValue: host },
                // The frame is told the colour scheme, which keeps its setting in the store.
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
            ],
        });
        fixture = TestBed.createComponent(PdfViewerComponent);
        component = fixture.componentInstance;
        frameWindow = { postMessage: vi.fn() };
        fixture.detectChanges();
        Object.defineProperty(component.frame.nativeElement, 'contentWindow', { value: frameWindow });
    });

    afterEach(() => fixture.destroy());

    it('frames the viewer page sandboxed to scripts only, never with the app origin', () => {
        const frame: HTMLIFrameElement = fixture.nativeElement.querySelector('iframe');

        // allow-same-origin would hand the frame the app's cookies and /be; nothing else is needed.
        expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
        expect(frame.getAttribute('src')).toBe('assets/pdf-viewer/viewer.html');
        expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
        // The frame may never go full screen itself: the app's own button does it.
        expect(frame.hasAttribute('allow')).toBe(false);
        expect(frame.hasAttribute('allowfullscreen')).toBe(false);
    });

    describe('the page it frames, per build', () => {
        const wasTarget = environment.target;

        afterEach(() => environment.target = wasTarget);

        // The extension declares the copied page a sandbox page; desktop serves it from the main
        // process, because a sandboxed frame from file:// is refused its own script and styles.
        for (const [target, page] of [
            ['web', 'assets/pdf-viewer/viewer.html'],
            ['extension', 'assets/pdf-viewer/viewer.html'],
            ['desktop', 'sv-viewer://pdf/assets/pdf-viewer/viewer.html'],
        ]) {
            it(`${target}: ${page}`, () => {
                environment.target = target;
                expect(sandboxedViewerPage(PDF_VIEWER_PAGE)).toBe(page);
            });
        }

        it('binds it to the frame, sandboxed exactly as on web', () => {
            environment.target = 'desktop';
            const desktop = TestBed.createComponent(PdfViewerComponent);
            desktop.detectChanges();
            const frame: HTMLIFrameElement = desktop.nativeElement.querySelector('iframe');
            expect(frame.getAttribute('src')).toBe(sandboxedViewerPage(PDF_VIEWER_PAGE));
            expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
            expect(frame.hasAttribute('allow')).toBe(false);
            desktop.destroy();
        });
    });

    describe('reading and searching on a phone', () => {
        it('hands the window the whole screen while the frame reads, and takes its own button away', () => {
            fromFrame({ type: 'immersive', on: true });
            fixture.detectChanges();

            expect(host.setImmersive).toHaveBeenCalledTimes(1);

            expect(host.setImmersive).toHaveBeenCalledWith(true);
            expect(fixture.nativeElement.querySelector('[data-testid="pdf-viewer-fullscreen"]')).toBeNull();

            fromFrame({ type: 'immersive', on: false });
            fixture.detectChanges();
            expect(host.setImmersive).toHaveBeenCalledWith(false);
            expect(fixture.nativeElement.querySelector('[data-testid="pdf-viewer-fullscreen"]')).not.toBeNull();
        });

        it('takes nothing but a true or false, and only from its frame', () => {
            fromFrame({ type: 'immersive', on: 'yes' });
            fromFrame({ type: 'immersive' });
            fromFrame({ type: 'immersive', on: true }, window);

            expect(host.setImmersive).not.toHaveBeenCalled();
        });
    });

    it('presses the frame\'s Escape on the frame, where the window hears it, and no other key', () => {
        const keys: [string, EventTarget][] = [];
        const listener = (event: KeyboardEvent) => keys.push([event.key, event.target]);
        document.addEventListener('keydown', listener);
        fromFrame({ type: 'key', key: 'Escape' });
        fromFrame({ type: 'key', key: 'Enter' });
        fromFrame({ type: 'key', key: 'Escape' }, window);
        document.removeEventListener('keydown', listener);

        expect(keys).toEqual([['Escape', fixture.nativeElement.querySelector('iframe')]]);
    });

    describe('full screen', () => {
        function button(): HTMLButtonElement {
            return fixture.nativeElement.querySelector('[data-testid="pdf-viewer-fullscreen"]');
        }

        it('is the app\'s button, outside the frame, and takes the viewer full screen', () => {
            const request = vi.spyOn(component.stage.nativeElement, 'requestFullscreen').mockResolvedValue();

            expect(button(), 'shown').not.toBeNull();
            expect(component.frame.nativeElement.contains(button())).toBe(false);
            button().click();

            expect(request).toHaveBeenCalledTimes(1);
            expect(button().getAttribute('aria-label')).toBe('Full screen');
        });

        it('follows the document, so leaving with Esc flips it back', () => {
            vi.spyOn(document, 'fullscreenElement', 'get').mockReturnValue(component.stage.nativeElement);
            document.dispatchEvent(new Event('fullscreenchange'));
            fixture.detectChanges();

            expect(component.fullscreen).toBe(true);
            expect(button().getAttribute('aria-label')).toBe('Exit full screen');
        });

        it('leaves full screen when it is the one in it and the viewer closes', () => {
            const exit = vi.spyOn(document, 'exitFullscreen').mockResolvedValue();
            component.fullscreen = true;
            fixture.destroy();

            expect(exit).toHaveBeenCalledTimes(1);
        });
    });

    it('fetches the PDF without the app\'s credentials', () => {
        expect(fetchSpy).toHaveBeenCalledWith(new URL(PDF), expect.objectContaining({ credentials: 'omit' }));
    });

    it('hands pdf.js and the PDF to the frame once it is ready, transferring the bytes', async () => {
        fromFrame({ type: 'ready' });
        await settle();

        // The scheme first (the frame draws its toolbar in it), then the document.
        expect(frameWindow.postMessage).toHaveBeenCalledTimes(2);
        expect(vi.mocked(frameWindow.postMessage).mock.calls[0]).toEqual([{ type: 'scheme', dark: false }, '*']);
        const [message, target, transfer] = vi.mocked(frameWindow.postMessage).mock.lastCall;
        expect(message.type).toBe('open');
        expect(message.code).toEqual({
            lib: '// pdf.min.mjs',
            worker: '// pdf.worker.min.mjs',
            viewer: '// pdf_viewer.mjs',
        });
        expect(new Uint8Array(message.data)).toEqual(new Uint8Array([0x25, 0x50, 0x44, 0x46]));
        expect(target).toBe('*');
        expect(transfer).toEqual([message.data]);
        for (const path of Object.values(PDFJS_CODE)) {
            expect(fetchSpy).toHaveBeenCalledWith(new URL(path, document.baseURI), undefined);
        }
    });

    it('sends the document only once, however often the frame says ready', async () => {
        fromFrame({ type: 'ready' });
        fromFrame({ type: 'ready' });
        await settle();

        const opens = vi.mocked(frameWindow.postMessage).mock.calls.filter(([message]) => message.type === 'open');
        expect(opens.length).toBe(1);
        expect(frameWindow.postMessage).toHaveBeenCalledTimes(2);
    });

    it('ignores messages from any window but its frame', async () => {
        fromFrame({ type: 'ready' }, window);
        fromFrame({ type: 'asset', id: 1, kind: 'standardFontDataUrl', filename: 'FoxitSans.pfb' }, {});
        await settle();

        expect(frameWindow.postMessage).not.toHaveBeenCalled();
    });

    it('serves a font pdf.js asks for', async () => {
        fromFrame({ type: 'asset', id: 7, kind: 'standardFontDataUrl', filename: 'FoxitSans.pfb' });
        await settle();

        const [message, , transfer] = vi.mocked(frameWindow.postMessage).mock.lastCall;
        expect(message.id).toBe(7);
        expect(new Uint8Array(message.bytes)).toEqual(new Uint8Array([1, 2, 3]));
        expect(transfer).toEqual([message.bytes]);
    });

    it('refuses a request outside the pdf.js folders without fetching it', async () => {
        fetchSpy.mockClear();
        fromFrame({ type: 'asset', id: 8, kind: 'cMapUrl', filename: '../../be/api/users/me' });
        await settle();

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(frameWindow.postMessage).toHaveBeenCalledWith({ type: 'asset', id: 8, error: 'not served' }, '*');
    });

    it('says so when the PDF cannot be fetched, and hides the frame', async () => {
        fixture.destroy();
        fetchSpy.mockImplementation((input: RequestInfo | URL) => respond('', String(input) === PDF ? 403 : 200));
        fixture = TestBed.createComponent(PdfViewerComponent);
        fixture.detectChanges();
        await settle();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="pdf-viewer-error"]').textContent)
            .toContain('HTTP 403');
        expect(fixture.nativeElement.querySelector('iframe').hidden).toBe(true);
    });

    it('stops listening, and stops the download, when closed', () => {
        const remove = vi.spyOn(window, 'removeEventListener');
        const signal: AbortSignal = vi.mocked(fetchSpy).mock.calls.find(call => String(call[0]) === PDF)[1].signal;
        fixture.destroy();

        expect(remove).toHaveBeenCalledWith('message', expect.any(Function));
        expect(signal.aborted).toBe(true);
    });
});

describe('pdfAssetPath', () => {
    it('maps each kind pdf.js fetches to its folder', () => {
        expect(pdfAssetPath('cMapUrl', 'UniJIS-UTF16-H.bcmap')).toBe('assets/pdfjs/cmaps/UniJIS-UTF16-H.bcmap');
        expect(pdfAssetPath('standardFontDataUrl', 'FoxitSans.pfb')).toBe('assets/pdfjs/standard_fonts/FoxitSans.pfb');
        expect(pdfAssetPath('wasmUrl', 'openjpeg.wasm')).toBe('assets/pdfjs/wasm/openjpeg.wasm');
    });

    it('refuses anything that could leave those folders', () => {
        for (const filename of ['../index.html', '..', '.hidden', 'a/b.bcmap', 'a\\b', '%2e%2e', '', 'x?y', null, 5]) {
            expect(pdfAssetPath('cMapUrl', filename), String(filename)).toBeNull();
        }
    });

    it('refuses a kind it does not know, inherited names included', () => {
        for (const kind of ['iccUrl', '__proto__', 'toString', 'constructor', undefined]) {
            expect(pdfAssetPath(kind, 'openjpeg.wasm'), String(kind)).toBeNull();
        }
    });
});
