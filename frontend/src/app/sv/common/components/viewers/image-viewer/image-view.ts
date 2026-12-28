/**
 * Where an image sits in the viewer's content area: the pure half of `ImageViewerComponent`,
 * which only reads pointers and writes the result to the element.
 *
 * The image is centred in the area and offset by `x`/`y` (CSS pixels, from the area's centre),
 * shown at `scale` of its natural size and turned by `rotation`. Every function returns a new
 * view and leaves the one it was given alone.
 */

export interface Size {
    width: number;
    height: number;
}

/** A point in the area, measured from its centre. */
export interface Point {
    x: number;
    y: number;
}

export type Rotation = 0 | 90 | 180 | 270;

/** `fit` follows the area as it resizes; `zoom` keeps its scale (1:1 is a zoom of 1). */
export type ViewMode = 'fit' | 'zoom';

export interface ImageView {
    natural: Size;
    area: Size;
    rotation: Rotation;
    mode: ViewMode;
    scale: number;
    x: number;
    y: number;
}

/** One press of + or −. */
export const ZOOM_STEP = 1.25;
/** How far in a zoom goes, as a scale of the natural size, unless fitting goes further. */
export const MAX_ZOOM = 8;
/**
 * The longest shown side a zoom may reach, in CSS pixels: a large photo at 8× would be a
 * 48000 px element, which a phone's GPU drops (the image goes blank) or pans in stutters.
 * 1:1 is always allowed, whatever the size.
 */
export const MAX_EDGE = 16384;
/** The longest side, in CSS pixels, that a small image is scaled up towards when it is fitted. */
const MIN_DISPLAY = 192;

const CENTRE: Point = { x: 0, y: 0 };

/** Scales equal within floating-point noise: a zoom stepped out and back in lands near, not on. */
export function near(a: number, b: number): boolean {
    return Math.abs(a - b) < 1e-6;
}

/** The image's box once turned: a quarter turn swaps its sides. */
function turnedSize({ width, height }: Size, rotation: Rotation): Size {
    return rotation % 180 ? { width: height, height: width } : { width, height };
}

/**
 * The scale that fits the image to the area. One larger than the area is shrunk to fit; one
 * smaller is shown at 1:1, or, when it is tiny (an icon, a favicon), scaled up by a whole factor
 * towards `MIN_DISPLAY`, so its pixels stay square under `image-rendering: pixelated`.
 */
export function fitScale(natural: Size, area: Size, rotation: Rotation): number {
    const turned = turnedSize(natural, rotation);
    if (!turned.width || !turned.height || !area.width || !area.height) { return 1; }
    const contain = Math.min(area.width / turned.width, area.height / turned.height);
    if (contain < 1) { return contain; }
    const upscale = Math.floor(MIN_DISPLAY / Math.max(turned.width, turned.height));
    return Math.max(1, Math.min(upscale, MAX_ZOOM, Math.floor(contain)));
}

/** As far out as a zoom goes: fitted, or 1:1 for an image fitting scales up. */
export function minScale(view: ImageView, fitted = fitScale(view.natural, view.area, view.rotation)): number {
    return Math.min(fitted, 1);
}

export function maxScale(view: ImageView, fitted = fitScale(view.natural, view.area, view.rotation)): number {
    const longest = Math.max(view.natural.width, view.natural.height, 1);
    return Math.max(fitted, 1, Math.min(MAX_ZOOM, MAX_EDGE / longest));
}

export function canZoomIn(view: ImageView): boolean {
    return view.scale < maxScale(view) && !near(view.scale, maxScale(view));
}

export function canZoomOut(view: ImageView): boolean {
    return view.scale > minScale(view) && !near(view.scale, minScale(view));
}

export function isActualSize(view: ImageView): boolean {
    return near(view.scale, 1);
}

/** Fitted larger than 1:1: a small image scaled up. */
export function isUpscaled(view: ImageView): boolean {
    return view.mode === 'fit' && view.scale > 1 && !near(view.scale, 1);
}

/** A new image, fitted. */
export function initialView(natural: Size, area: Size): ImageView {
    return fit({ natural, area, rotation: 0, mode: 'fit', scale: 1, x: 0, y: 0 });
}

export function fit(view: ImageView): ImageView {
    return { ...view, mode: 'fit', scale: fitScale(view.natural, view.area, view.rotation), x: 0, y: 0 };
}

/** The area changed size: a fitted image fits again, a zoomed one keeps its scale. */
export function resize(view: ImageView, area: Size): ImageView {
    const next = { ...view, area };
    return next.mode === 'fit' ? fit(next) : clampPan(next);
}

/** Zooms to `scale`, keeping the point under `at` where it is. */
export function zoomTo(view: ImageView, scale: number, at: Point = CENTRE): ImageView {
    const fitted = fitScale(view.natural, view.area, view.rotation);
    const target = Math.min(Math.max(scale, minScale(view, fitted)), maxScale(view, fitted));
    if (near(target, fitted)) { return { ...view, mode: 'fit', scale: fitted, x: 0, y: 0 }; }
    const k = target / view.scale;
    return clampPan({
        ...view,
        mode: 'zoom',
        scale: target,
        x: at.x - (at.x - view.x) * k,
        y: at.y - (at.y - view.y) * k,
    });
}

export function zoomBy(view: ImageView, factor: number, at?: Point): ImageView {
    return zoomTo(view, view.scale * factor, at);
}

/** 1:1, with the point under `at` kept where it is. */
export function actualSize(view: ImageView, at?: Point): ImageView {
    return zoomTo(view, 1, at);
}

/** Double-click and double-tap: fitted goes to 1:1 at that point, anything else goes back to fit. */
export function toggle(view: ImageView, at?: Point): ImageView {
    return view.mode === 'fit' && !isActualSize(view) ? actualSize(view, at) : fit(view);
}

/** A quarter turn clockwise. A fitted image fits its new shape; a zoomed one is re-centred. */
export function rotate(view: ImageView): ImageView {
    const next = { ...view, rotation: ((view.rotation + 90) % 360) as Rotation, x: 0, y: 0 };
    return next.mode === 'fit' ? fit(next) : zoomTo(next, next.scale);
}

export function panBy(view: ImageView, dx: number, dy: number): ImageView {
    return clampPan({ ...view, x: view.x + dx, y: view.y + dy });
}

/** The image's shown box, turned. */
export function shownSize(view: ImageView): Size {
    const turned = turnedSize(view.natural, view.rotation);
    return { width: turned.width * view.scale, height: turned.height * view.scale };
}

/** Whether the image overflows the area, so dragging moves it. */
export function pannable(view: ImageView): boolean {
    const shown = shownSize(view);
    return shown.width > view.area.width + 0.5 || shown.height > view.area.height + 0.5;
}

/**
 * Keeps the image over the area: an axis it overflows can move until an edge meets the area's
 * edge, and an axis it does not overflow stays centred.
 */
export function clampPan(view: ImageView): ImageView {
    const shown = shownSize(view);
    const limit = (extent: number, area: number) => Math.max(0, (extent - area) / 2);
    const clamp = (value: number, max: number) => Math.min(Math.max(value, -max), max);
    return {
        ...view,
        x: clamp(view.x, limit(shown.width, view.area.width)),
        y: clamp(view.y, limit(shown.height, view.area.height)),
    };
}

export function percentOf(view: ImageView): number {
    return Math.round(view.scale * 100);
}
