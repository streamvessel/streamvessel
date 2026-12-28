import type { Mock, MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { ViewerHost } from '../../../../storage-manager/file-actions/file-viewer/viewer-host';
import { environment } from '../../../../../../environments/environment';
import { OFFICE_CODE, OfficeViewerComponent, OFFICE_VIEWER_PAGE } from './office-viewer.component';
import { sandboxedViewerPage } from '../sandboxed-frame-fetch';
import { KeyValueStorage } from '../../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../../service/runtime/testing/fake-key-value-storage';
import { spyObj } from '../../../../../../testing/spy-obj';

describe('OfficeViewerComponent', () => {
    const LINK = 'https://bucket.example/report.docx?X-Amz-Signature=abc';
    const BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    let fixture: ComponentFixture<OfficeViewerComponent>;
    let component: OfficeViewerComponent;
    let fetchSpy: Mock;
    let frameWindow: { postMessage: Mock };
    let host: MockedObject<ViewerHost>;
    let config: { data: unknown };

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

    function create(name: string): void {
        // One config for the module; each viewer reads its data when it is created.
        config.data = { event: { name, extension: name.split('.').pop() }, url: LINK };
        fixture = TestBed.createComponent(OfficeViewerComponent);
        component = fixture.componentInstance;
        frameWindow = { postMessage: vi.fn() };
        fixture.detectChanges();
        Object.defineProperty(component.frame.nativeElement, 'contentWindow', { value: frameWindow });
    }

    beforeEach(() => {
        fetchSpy = vi.spyOn(window, 'fetch').mockImplementation((input: RequestInfo | URL) => {
            const url = String(input);
            if (url === LINK) {
                return respond(BYTES);
            }
            if (url.endsWith('.js')) {
                return respond(`// ${url.split('/').pop()}`);
            }
            return respond('', 404);
        });
        host = spyObj<ViewerHost>('ViewerHost', ['fail', 'describe']);
        config = { data: {} };
        TestBed.configureTestingModule({
            declarations: [OfficeViewerComponent],
            providers: [
                { provide: DynamicDialogConfig, useValue: config },
                { provide: ViewerHost, useValue: host },
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
            ],
        });
    });

    afterEach(() => fixture?.destroy());

    it('frames the viewer page sandboxed to scripts only, never with the app origin', () => {
        create('report.docx');
        const frame: HTMLIFrameElement = fixture.nativeElement.querySelector('iframe');

        // allow-same-origin would hand a file that breaks a parser the app's cookies and /be.
        expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
        expect(frame.getAttribute('src')).toBe('assets/office-viewer/viewer.html');
        expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
        expect(frame.hasAttribute('allow')).toBe(false);
    });

    describe('the page it frames, per build', () => {
        const wasTarget = environment.target;

        afterEach(() => environment.target = wasTarget);

        for (const [target, page] of [
            ['web', 'assets/office-viewer/viewer.html'],
            ['extension', 'assets/office-viewer/viewer.html'],
            ['desktop', 'sv-viewer://pdf/assets/office-viewer/viewer.html'],
        ]) {
            it(`${target}: ${page}`, () => {
                environment.target = target;
                expect(sandboxedViewerPage(OFFICE_VIEWER_PAGE)).toBe(page);
            });
        }
    });

    it('fetches the file without the app\'s credentials', () => {
        create('report.docx');
        expect(fetchSpy).toHaveBeenCalledWith(new URL(LINK), expect.objectContaining({ credentials: 'omit' }));
    });

    it('hands a Word document\'s scripts and bytes to the frame once it is ready, transferring the bytes', async () => {
        create('report.docx');
        fromFrame({ type: 'ready' });
        await settle();

        expect(frameWindow.postMessage).toHaveBeenCalledTimes(2);
        expect(vi.mocked(frameWindow.postMessage).mock.calls[0]).toEqual([{ type: 'scheme', dark: false }, '*']);
        const [message, target, transfer] = vi.mocked(frameWindow.postMessage).mock.lastCall;
        expect(message.type).toBe('open');
        expect(message.format).toBe('word');
        // JSZip first: docx-preview reads its global.
        expect(message.code).toEqual(['// jszip.min.js', '// docx-preview.min.js']);
        expect(new Uint8Array(message.data)).toEqual(BYTES);
        expect(target).toBe('*');
        expect(transfer).toEqual([message.data]);
    });

    it('hands a workbook SheetJS, for every format SheetJS reads', async () => {
        for (const name of ['budget.xlsx', 'budget.xls', 'budget.ods']) {
            fixture?.destroy();
            create(name);
            fromFrame({ type: 'ready' });
            await settle();

            const [message] = vi.mocked(frameWindow.postMessage).mock.lastCall;
            expect(message.format, name).toBe('spreadsheet');
            expect(message.code, name).toEqual(['// xlsx.full.min.js']);
        }
        for (const path of OFFICE_CODE.spreadsheet) {
            expect(fetchSpy).toHaveBeenCalledWith(new URL(path, document.baseURI), undefined);
        }
    });

    it('sends the file only once, however often the frame says ready', async () => {
        create('report.docx');
        fromFrame({ type: 'ready' });
        fromFrame({ type: 'ready' });
        await settle();

        const opens = vi.mocked(frameWindow.postMessage).mock.calls.filter(([message]) => message.type === 'open');
        expect(opens.length).toBe(1);
    });

    it('ignores messages from any window but its frame', async () => {
        create('report.docx');
        fromFrame({ type: 'ready' }, window);
        fromFrame({ type: 'shown', sheets: 3 }, {});
        await settle();

        expect(frameWindow.postMessage).not.toHaveBeenCalled();
        expect(host.describe).not.toHaveBeenCalled();
    });

    it('puts the frame\'s sheet count in the window\'s header, and nothing else the frame says', () => {
        create('budget.xlsx');
        fromFrame({ type: 'shown', sheets: 3 });
        fromFrame({ type: 'shown', sheets: 'Click here to sign in again' });
        fromFrame({ type: 'shown', sheets: 1.5 });

        expect(host.describe).toHaveBeenCalledTimes(1);
        expect(host.describe).toHaveBeenCalledWith('3 sheets');
    });

    it('presses the frame\'s Escape on the frame, where the window hears it, and no other key', () => {
        create('report.docx');
        const keys: [string, EventTarget][] = [];
        const listener = (event: KeyboardEvent) => keys.push([event.key, event.target]);
        document.addEventListener('keydown', listener);
        fromFrame({ type: 'key', key: 'Escape' });
        fromFrame({ type: 'key', key: 'Enter' });
        fromFrame({ type: 'key', key: 'Escape' }, window);
        document.removeEventListener('keydown', listener);

        expect(keys).toEqual([['Escape', fixture.nativeElement.querySelector('iframe')]]);
    });

    it('says so when the file cannot be fetched, and hides the frame', async () => {
        fetchSpy.mockImplementation((input: RequestInfo | URL) => respond('', String(input) === LINK ? 403 : 200));
        create('report.docx');
        await settle();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="office-viewer-error"]').textContent)
            .toContain('HTTP 403');
        expect(fixture.nativeElement.querySelector('iframe').hidden).toBe(true);
    });

    it('hands a refused read to the window, which explains it', async () => {
        fetchSpy.mockImplementation((input: RequestInfo | URL) => String(input) === LINK
            ? Promise.reject(new TypeError('Failed to fetch')) : respond('// code'));
        create('report.docx');
        await settle();

        expect(host.fail).toHaveBeenCalledWith(expect.stringContaining('Failed to fetch'), { browserRead: true });
    });

    it('reads nothing for a format it does not draw', () => {
        create('deck.pptx');
        fixture.detectChanges();

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(fixture.nativeElement.querySelector('[data-testid="office-viewer-error"]')).not.toBeNull();
    });

    it('stops listening, and stops the download, when closed', () => {
        create('report.docx');
        const remove = vi.spyOn(window, 'removeEventListener');
        const signal: AbortSignal = vi.mocked(fetchSpy).mock.calls.find(call => String(call[0]) === LINK)[1].signal;
        fixture.destroy();

        expect(remove).toHaveBeenCalledWith('message', expect.any(Function));
        expect(signal.aborted).toBe(true);
    });
});
