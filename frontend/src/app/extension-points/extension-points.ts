import { InjectionToken, Type } from '@angular/core';

/**
 * Where code outside the public shell plugs into it. Every point is empty by
 * default, and the shell renders nothing for an empty one, so a build that
 * contributes nothing gets the bare shell rather than a gap.
 *
 * Startup work needs no point of its own: a contributing module provides an
 * APP_INITIALIZER, which runs concurrently with the shell's.
 */

/** A contributed component, or null where the contributor decides it has nothing to show. */
export type ShellComponent = Type<unknown> | null;

/**
 * Banners drawn above the topbar, in provider order. Each one claims
 * BannerSlot while it is up, which is what offsets the layout.
 */
export const SHELL_BANNERS = new InjectionToken<ShellComponent[]>('SHELL_BANNERS');

/** Components drawn in the topbar, after the menu button. */
export const TOPBAR_ITEMS = new InjectionToken<ShellComponent[]>('TOPBAR_ITEMS');

/**
 * Components drawn on a public link's page, under what the link shares and in place of it when
 * the link cannot open. They read the page through `PublicLinkVisit`; the hosted build's
 * invitations to sign up are the only ones today.
 */
export const PUBLIC_LINK_PANELS = new InjectionToken<ShellComponent[]>('PUBLIC_LINK_PANELS');

/** The components a point holds, an unprovided one being empty. */
export function contributed(components: ShellComponent[] | null): Type<unknown>[] {
    return (components ?? []).filter((c): c is Type<unknown> => !!c);
}

export type MenuSection = 'help';

/**
 * Rows a contributor adds to one sidebar section, ahead of the shell's own rows
 * there. `items()` runs whenever the menu is rebuilt, so it may read live state.
 */
export interface MenuContribution {
    readonly section: MenuSection;
    items(): any[];
}

export const MENU_ITEMS = new InjectionToken<MenuContribution[]>('MENU_ITEMS');
