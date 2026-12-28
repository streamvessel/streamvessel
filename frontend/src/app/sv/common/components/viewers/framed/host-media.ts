import { ElementRef, inject } from '@angular/core';
import { FramedMediaDirective, MediaLike } from './framed-media.directive';

export type { MediaLike } from './framed-media.directive';

/**
 * For a directive on a media element: where its events arrive and what to read and drive. The
 * same `<video>` in the page; for a framed one, the `<iframe>` and its `FramedMedia`.
 * Called from a constructor, since it injects.
 */
export function hostMedia(): { target: HTMLElement; media: MediaLike } {
    const target = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const framed = inject(FramedMediaDirective, { self: true, optional: true });
    // The player plays sound on a `<video>` as well, so the sizes are there to read.
    return { target, media: framed?.media ?? (target as HTMLVideoElement) };
}
