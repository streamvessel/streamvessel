import { actualSize, clampPan, fit, fitScale, ImageView, initialView, MAX_EDGE, MAX_ZOOM, maxScale, minScale, pannable, panBy, percentOf, resize, rotate, shownSize, toggle, ZOOM_STEP, zoomBy, zoomTo, } from './image-view';

describe('image view', () => {
    const area = { width: 1000, height: 600 };
    const photo = initialView({ width: 4000, height: 3000 }, area);

    describe('fit', () => {
        it('shrinks a large image to the area, whole', () => {
            expect(photo.mode).toBe('fit');
            expect(photo.scale).toBeCloseTo(0.2);
            const shown = shownSize(photo);
            expect(shown.width).toBeLessThanOrEqual(area.width);
            expect(shown.height).toBeLessThanOrEqual(area.height);
            expect(pannable(photo)).toBe(false);
        });

        // The audit's 6000×800 panorama was a 47 px strip on a phone.
        it('fits a panorama by its width', () => {
            const panorama = initialView({ width: 6000, height: 800 }, { width: 390, height: 700 });
            expect(shownSize(panorama).width).toBeCloseTo(390);
        });

        it('shows an image smaller than the area at 1:1', () => {
            expect(initialView({ width: 640, height: 480 }, area).scale).toBe(1);
        });

        it('scales a tiny image up by a whole factor, no further than the area allows', () => {
            expect(fitScale({ width: 48, height: 48 }, area, 0)).toBe(4);
            expect(fitScale({ width: 16, height: 16 }, area, 0)).toBe(MAX_ZOOM);
            expect(fitScale({ width: 48, height: 48 }, { width: 100, height: 100 }, 0)).toBe(2);
        });

        it('is 1 while the area has no size yet', () => {
            expect(fitScale({ width: 400, height: 300 }, { width: 0, height: 0 }, 0)).toBe(1);
        });

        it('fits again when the area resizes, and keeps a zoom when it does not fit', () => {
            expect(resize(photo, { width: 500, height: 600 }).scale).toBeCloseTo(0.125);
            const zoomed = zoomTo(photo, 0.5);
            expect(resize(zoomed, { width: 500, height: 600 }).scale).toBe(0.5);
        });
    });

    describe('1:1 and zoom', () => {
        it('shows the image at its natural size', () => {
            const actual = actualSize(photo);
            expect(actual.mode).toBe('zoom');
            expect(actual.scale).toBe(1);
            expect(percentOf(actual)).toBe(100);
            expect(pannable(actual)).toBe(true);
        });

        it('zooms in and out by a step', () => {
            const zoomedIn = zoomBy(photo, ZOOM_STEP);
            expect(zoomedIn.mode).toBe('zoom');
            expect(zoomedIn.scale).toBeCloseTo(0.25);
            expect(zoomBy(zoomedIn, 1 / ZOOM_STEP).mode).toBe('fit');
        });

        it('stops at fit going out and at the maximum going in', () => {
            expect(zoomBy(photo, 0.1).scale).toBeCloseTo(minScale(photo));
            expect(zoomBy(photo, 1000).scale).toBe(maxScale(photo));
            // 4000 px wide: the shown edge, not the multiple, is the limit.
            expect(maxScale(photo)).toBeCloseTo(MAX_EDGE / 4000);
        });

        it('zooms a small image to the full multiple, and a huge one at least to 1:1', () => {
            expect(maxScale(initialView({ width: 640, height: 480 }, area))).toBe(MAX_ZOOM);
            expect(maxScale(initialView({ width: 30000, height: 20000 }, area))).toBe(1);
        });

        it('lets a scaled-up image zoom out to 1:1', () => {
            const icon = initialView({ width: 48, height: 48 }, area);
            expect(minScale(icon)).toBe(1);
            expect(zoomBy(icon, 0.01).scale).toBe(1);
        });

        it('keeps the point under the cursor where it is', () => {
            const at = { x: 200, y: -100 };
            const zoomed = zoomTo(photo, 1, at);
            // The image point under `at` was (at - pan) / scale before; it must map back to `at`.
            const before = { x: (at.x - photo.x) / photo.scale, y: (at.y - photo.y) / photo.scale };
            expect(before.x * zoomed.scale + zoomed.x).toBeCloseTo(at.x);
            expect(before.y * zoomed.scale + zoomed.y).toBeCloseTo(at.y);
        });
    });

    describe('toggle', () => {
        it('goes from fit to 1:1 and back', () => {
            const actual = toggle(photo, { x: 10, y: 10 });
            expect(actual.scale).toBe(1);
            expect(toggle(actual).mode).toBe('fit');
        });

        it('takes a zoomed image back to fit', () => {
            expect(toggle(zoomTo(photo, 2)).mode).toBe('fit');
        });
    });

    describe('rotate', () => {
        it('turns a quarter at a time and fits the turned shape', () => {
            const turned = rotate(photo);
            expect(turned.rotation).toBe(90);
            // 3000 wide by 4000 high now: the height decides.
            expect(turned.scale).toBeCloseTo(0.15);
            expect(rotate(rotate(rotate(turned))).rotation).toBe(0);
        });

        it('keeps a zoom and re-centres it', () => {
            const turned = rotate(panBy(actualSize(photo), 300, 200));
            expect(turned.scale).toBe(1);
            expect(turned.x).toBe(0);
            expect(turned.y).toBe(0);
        });
    });

    describe('pan', () => {
        it('moves a zoomed image no further than its edges', () => {
            const actual = actualSize(photo);
            const moved = panBy(actual, 10_000, -10_000);
            expect(moved.x).toBe((4000 - area.width) / 2);
            expect(moved.y).toBe(-(3000 - area.height) / 2);
        });

        it('keeps an image that does not overflow centred', () => {
            const moved = panBy(photo, 50, 50);
            expect(moved.x).toBe(0);
            expect(moved.y).toBe(0);
        });

        it('clamps one axis only when only that one overflows', () => {
            const wide: ImageView = { ...fit(initialView({ width: 2000, height: 100 }, area)), scale: 1, mode: 'zoom' };
            const moved = clampPan({ ...wide, x: 5000, y: 5000 });
            expect(moved.x).toBe(500);
            expect(moved.y).toBe(0);
        });
    });
});
