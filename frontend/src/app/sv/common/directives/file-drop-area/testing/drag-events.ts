import { NgZone } from '@angular/core';

/** A drag whose dataTransfer carries `types` and, as during a real dragover, no readable data. */
export function typedDragEvent(type: string, types: string[]): DragEvent {
    const event = new DragEvent(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { dropEffect: '', types, getData: () => '' } });
    return event;
}

/** A drag of one OS file, `a.txt`, in the shape the directive reads it. */
export function osFileDragEvent(type: string): DragEvent {
    const event = new DragEvent(type, { bubbles: true, cancelable: true });
    const entry = {
        webkitGetAsEntry: () => ({ isFile: true, isDirectory: false }),
        getAsFile: () => new File(['A'], 'a.txt'),
    } as unknown as DataTransferItem;
    Object.defineProperty(event, 'dataTransfer', {
        value: { dropEffect: '', types: ['Files'], getData: () => '', items: { length: 1, 0: entry } },
    });
    return event;
}

/** How many change-detection passes `work` cost, counted as the zone reports them. */
export function passesDuring(zone: NgZone, work: () => void): number {
    let passes = 0;
    const counting = zone.onMicrotaskEmpty.subscribe(() => passes++);
    try {
        work();
    } finally {
        counting.unsubscribe();
    }
    return passes;
}
