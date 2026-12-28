import { inject, InjectionToken } from '@angular/core';
import { AppMenu } from '../../../../service/runtime/app-menu';

/**
 * Whether the host has a menu bar of its own, as the desktop app does. There the app owns keys a
 * browser keeps for itself, such as Ctrl+R, which in a browser tab or the extension reloads the page.
 */
export const MENU_BAR = new InjectionToken<boolean>('MENU_BAR', {
    providedIn: 'root',
    factory: () => inject(AppMenu, { optional: true })?.available ?? false,
});
