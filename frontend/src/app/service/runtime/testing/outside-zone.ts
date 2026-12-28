import { NgZone } from '@angular/core';

/** Calls back the way `chrome.*` and the desktop preload do: outside Angular's zone. */
export function fromOutsideZone(call: () => void): void {
    new NgZone({}).runOutsideAngular(call);
}

/** Runs `call` inside an Angular zone, as a component or a root service subscribes. */
export function fromInsideZone(call: () => void): void {
    new NgZone({}).run(call);
}
