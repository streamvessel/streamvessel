import { InjectionToken } from '@angular/core';

export type KeyPlatform = 'mac' | 'other';

export function detectPlatform(nav: Pick<Navigator, 'platform' | 'userAgent'>): KeyPlatform {
    return /Mac|iPhone|iPad|iPod/.test(nav.platform || nav.userAgent) ? 'mac' : 'other';
}

export const KEY_PLATFORM = new InjectionToken<KeyPlatform>('KEY_PLATFORM', {
    providedIn: 'root',
    factory: () => detectPlatform(navigator),
});
