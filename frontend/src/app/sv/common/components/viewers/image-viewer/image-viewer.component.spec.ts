import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { EMPTY, of } from 'rxjs';
import { ImageViewerComponent, SVG_SOURCE_REASON } from './image-viewer.component';
import { ViewerHost } from '../../../../storage-manager/file-actions/file-viewer/viewer-host';
import { spyObj } from '../../../../../../testing/spy-obj';

/** An image the browser decodes at the given size, with no network. */
function svgUrl(width: number, height: number): string {
    return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="teal"/></svg>`);
}

const BROKEN = 'data:image/png;base64,AAAA';

describe('ImageViewerComponent', () => {
    let fixture: ComponentFixture<ImageViewerComponent>;
    let component: ImageViewerComponent;
    let host: MockedObject<ViewerHost>;
    let area: HTMLElement;
    const el = (testId: string): HTMLElement | null => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
    const img = () => el('image-viewer-img') as HTMLImageElement;

    function create(name: string, url: string, renew?: () => any): void {
        const extension = name.slice(name.lastIndexOf('.') + 1);
        TestBed.overrideProvider(DynamicDialogConfig, {
            useValue: { data: { url, event: { name, extension, key: 'pics/' + name }, renew } },
        });
        fixture = TestBed.createComponent(ImageViewerComponent);
        component = fixture.componentInstance;
        // The window's content area, which the viewer fills.
        area.appendChild(fixture.nativeElement);
        fixture.detectChanges();
    }

    /** Waits for the image to load or fail, as the browser reports it. */
    async function settled(): Promise<void> {
        await new Promise<void>(resolve => {
            const done = () => resolve();
            const image = img();
            if (image.complete && (component.view || vi.mocked(host.fail).mock.calls.length > 0)) {
                return done();
            }
            image.addEventListener('load', () => setTimeout(done), { once: true });
            image.addEventListener('error', () => setTimeout(done), { once: true });
        });
        fixture.detectChanges();
    }

    beforeEach(() => {
        host = spyObj<ViewerHost>('ViewerHost', ['setLoading', 'fail', 'describe', 'openAsText']);
        area = document.createElement('div');
        area.style.cssText = 'width: 1000px; height: 600px; display: flex; flex-direction: column;';
        document.body.appendChild(area);
        TestBed.configureTestingModule({
            declarations: [ImageViewerComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: DynamicDialogConfig, useValue: { data: {} } },
                { provide: ViewerHost, useValue: host },
            ],
        });
    });

    afterEach(() => area.remove());

    it('holds the window\'s spinner until the image has loaded', async () => {
        create('photo.png', svgUrl(4000, 3000));
        expect(host.setLoading).toHaveBeenCalledTimes(1);
        expect(host.setLoading).toHaveBeenCalledWith(true);

        await settled();

        expect(vi.mocked(host.setLoading).mock.lastCall).toEqual([false]);
        expect(host.fail).not.toHaveBeenCalled();
    });

    it('is named by the file, not "Image"', () => {
        create('holiday photo.jpg', svgUrl(10, 10));
        expect(img().alt).toBe('holiday photo.jpg');
    });

    it('reports the natural width × height for the header', async () => {
        create('photo.png', svgUrl(4000, 3000));
        await settled();
        expect(host.describe).toHaveBeenCalledTimes(1);
        expect(host.describe).toHaveBeenCalledWith('4000 × 3000');
    });

    describe('fit, 1:1 and zoom', () => {
        beforeEach(async () => {
            create('photo.png', svgUrl(4000, 3000));
            await settled();
        });

        it('fits the image to the area at first', () => {
            expect(component.view!.mode).toBe('fit');
            const box = img().getBoundingClientRect();
            const stage = el('image-stage')!.getBoundingClientRect();
            expect(box.width).toBeLessThanOrEqual(stage.width + 1);
            expect(box.height).toBeLessThanOrEqual(stage.height + 1);
            expect(el('image-zoom')!.textContent!.trim()).toBe('20%');
            expect(el('image-fit')!.getAttribute('aria-pressed')).toBe('true');
        });

        it('shows 1:1 from the toolbar, and fits again', () => {
            el('image-actual')!.click();
            fixture.detectChanges();
            expect(component.view!.scale).toBe(1);
            expect(img().style.width).toBe('4000px');
            expect(el('image-zoom')!.textContent!.trim()).toBe('100%');
            expect(el('image-stage')!.classList).toContain('pannable');

            el('image-fit')!.click();
            fixture.detectChanges();
            expect(component.view!.mode).toBe('fit');
        });

        it('zooms in and out from the toolbar', () => {
            el('image-zoom-in')!.click();
            fixture.detectChanges();
            expect(el('image-zoom')!.textContent!.trim()).toBe('25%');

            el('image-zoom-out')!.click();
            fixture.detectChanges();
            expect(el('image-zoom')!.textContent!.trim()).toBe('20%');
            // Fitted is as far out as it goes.
            expect((el('image-zoom-out') as HTMLButtonElement).disabled).toBe(true);
        });

        it('zooms with the + and − keys the window passes it, and fits on 0', () => {
            const key = (name: string) => component.onViewerKey(new KeyboardEvent('keydown', { key: name }));
            expect(key('+')).toBe(true);
            expect(component.view!.scale).toBeCloseTo(0.25);
            expect(el('image-zoom')!.textContent!.trim(), 'readout, without change detection').toBe('25%');
            key('1');
            expect(component.view!.scale).toBe(1);
            key('-');
            expect(component.view!.scale).toBeCloseTo(0.8);
            key('0');
            expect(component.view!.mode).toBe('fit');
        });

        it('hands back the keys it does not use', () => {
            expect(component.onViewerKey(new KeyboardEvent('keydown', { key: 'a' }))).toBe(false);
            expect(component.view!.mode).toBe('fit');
        });

        it('zooms with the wheel', () => {
            el('image-stage')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 500, clientY: 300, cancelable: true }));
            expect(component.view!.scale).toBeGreaterThan(0.2);
        });

        it('toggles fit and 1:1 on a double-tap', () => {
            const stage = el('image-stage')!;
            const tap = (timeStamp: number) => {
                for (const type of ['pointerdown', 'pointerup']) {
                    const event = new PointerEvent(type, { pointerId: 1, pointerType: 'touch', clientX: 400, clientY: 300, bubbles: true });
                    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
                    stage.dispatchEvent(event);
                }
            };
            tap(1000);
            tap(1100);
            expect(component.view!.scale).toBe(1);
            tap(2000);
            tap(2100);
            expect(component.view!.mode).toBe('fit');
        });

        // A mouse goes by the system's double-click, which may be slower than a tap's 300 ms.
        it('toggles fit and 1:1 on a mouse double-click, and not on two slow clicks', () => {
            const stage = el('image-stage')!;
            for (const timeStamp of [1000, 1100]) {
                for (const type of ['pointerdown', 'pointerup']) {
                    const event = new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', clientX: 400, clientY: 300, bubbles: true });
                    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
                    stage.dispatchEvent(event);
                }
            }
            expect(component.view!.mode, 'clicks are not taps').toBe('fit');
            stage.dispatchEvent(new MouseEvent('dblclick', { clientX: 400, clientY: 300, bubbles: true }));
            expect(component.view!.scale).toBe(1);
        });

        // Chrome reports Ctrl held over a notched wheel as a ctrlKey wheel of 100, like a pinch's.
        it('zooms one step for a notch with Ctrl held, not a pinch\'s jump', () => {
            el('image-stage')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, clientX: 500, clientY: 300, cancelable: true }));
            expect(component.view!.scale).toBeLessThan(0.2 * 1.5);
        });

        it('rotates a quarter turn and fits the turned shape', () => {
            el('image-rotate')!.click();
            fixture.detectChanges();
            expect(component.view!.rotation).toBe(90);
            expect(img().style.transform).toContain('rotate(90deg)');
            expect(component.view!.scale).toBeCloseTo(0.15);
        });

        it('keeps the toolbar visible without a hover', () => {
            const toolbar = el('image-toolbar')!;
            expect(getComputedStyle(toolbar).display).not.toBe('none');
            expect(getComputedStyle(toolbar).visibility).toBe('visible');
            expect(getComputedStyle(toolbar).opacity).toBe('1');
        });
    });

    describe('transparency', () => {
        for (const name of ['a.png', 'a.webp', 'a.gif', 'a.svg', 'a.avif', 'a.ico', 'A.PNG']) {
            it(`puts a checkerboard behind ${name}`, () => {
                create(name, svgUrl(10, 10));
                expect(img().classList).toContain('checkerboard');
            });
        }

        for (const name of ['a.jpg', 'a.jpeg', 'a.bmp']) {
            it(`puts none behind ${name}, which has no alpha`, () => {
                create(name, svgUrl(10, 10));
                expect(img().classList).not.toContain('checkerboard');
            });
        }
    });

    describe('a small image', () => {
        it('is scaled up, pixelated, and says so', async () => {
            create('icon.png', svgUrl(48, 48));
            await settled();
            expect(component.view!.scale).toBe(4);
            expect(el('image-upscaled-note')!.textContent!.trim()).toBe('Shown at 400%');
            expect(img().style.width).toBe('192px');
        });

        it('is neither pixelated nor noted when it is an SVG, which redraws sharp', async () => {
            create('icon.svg', svgUrl(48, 48));
            await settled();
            expect(img().classList).not.toContain('pixelated');
            expect(el('image-upscaled-note')).toBeNull();
        });

        it('says nothing at 1:1', async () => {
            create('photo.png', svgUrl(640, 480));
            await settled();
            expect(el('image-upscaled-note')).toBeNull();
        });
    });

    describe('a file the browser cannot show', () => {
        it('hands the window its error state rather than a broken image', async () => {
            create('scan.png', BROKEN);
            await settled();
            expect(host.fail).toHaveBeenCalledTimes(1);
            expect(vi.mocked(host.fail).mock.lastCall[1]).toEqual({ title: "This browser can't show this image (PNG)" });
        });

        it('tries a fresh link once before it fails', async () => {
            const renew = vi.fn().mockReturnValue(of(BROKEN + 'A'));
            create('scan.png', BROKEN, renew);
            await settled();
            expect(renew).toHaveBeenCalledTimes(1);
            expect(host.fail).not.toHaveBeenCalled();

            fixture.detectChanges();
            await new Promise<void>(resolve => img().addEventListener('error', () => setTimeout(resolve), { once: true }));
            expect(renew).toHaveBeenCalledTimes(1);
            expect(host.fail).toHaveBeenCalledTimes(1);
        });

        // Signed again within the same second, a presigned link is the same string: no new load,
        // no second error, and the spinner stayed up for good.
        it('fails at once when no fresh link comes', async () => {
            const renew = vi.fn().mockReturnValue(EMPTY);
            create('scan.png', BROKEN, renew);
            await settled();
            expect(host.fail).toHaveBeenCalledTimes(1);
        });

        it('fails at once when the fresh link is the same link', async () => {
            const renew = vi.fn().mockReturnValue(of(BROKEN));
            create('scan.png', BROKEN, renew);
            await settled();
            expect(renew).toHaveBeenCalledTimes(1);
            expect(host.fail).toHaveBeenCalledTimes(1);
        });
    });

    // A 320 px phone with Next and Previous leaves the image about 256 px.
    it('keeps every toolbar button inside a narrow area', async () => {
        area.style.width = '256px';
        create('logo.svg', svgUrl(100, 100));
        await settled();
        const stage = el('image-stage')!.getBoundingClientRect();
        const buttons = Array.from(el('image-toolbar')!.querySelectorAll('button'));
        expect(buttons.length).toBe(6);
        for (const button of buttons) {
            const box = button.getBoundingClientRect();
            expect(box.left, button.getAttribute('aria-label')!).toBeGreaterThanOrEqual(stage.left);
            expect(box.right, button.getAttribute('aria-label')!).toBeLessThanOrEqual(stage.right);
        }
    });

    describe('SVG', () => {
        it('offers View source, opened read-only as text', async () => {
            create('logo.svg', svgUrl(100, 100));
            await settled();
            el('image-view-source')!.click();
            expect(host.openAsText).toHaveBeenCalledTimes(1);
            expect(host.openAsText).toHaveBeenCalledWith(SVG_SOURCE_REASON);
        });

        it('is not offered for a raster', async () => {
            create('logo.png', svgUrl(100, 100));
            await settled();
            expect(el('image-view-source')).toBeNull();
        });
    });
});
