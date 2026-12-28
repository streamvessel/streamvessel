import { InjectionToken, Type } from '@angular/core';

/** A page of the web app contributed by another module, drawn inside the shell like the app's own. */
export interface SignedInPage {
    readonly path: string;
    /**
     * A dynamic `import()`: the contributing module is in the initial bundle, and a page that uses
     * the storage code would pull all of it in there.
     */
    readonly loadComponent: () => Promise<Type<unknown>>;
}

/**
 * Pages added to the signed-in part of the web app. `SvRoutingModule` turns each into a route and
 * decides who may open it: a signed-in, registered user, who comes back to the page with its query
 * intact. A packaged app has none of them.
 */
export const SIGNED_IN_PAGES = new InjectionToken<SignedInPage[]>('SIGNED_IN_PAGES');
