import { environment } from '../../environments/environment';
import { packagedApp, serverChangeable } from './target';

/** The origin the user chose instead of the build's; '' for the build's. Set by ServerAddressService. */
let chosenOrigin = '';

export function useChosenServer(origin: string): void {
    chosenOrigin = origin;
}

/** The server this build starts on, and goes back to when the user's choice is cleared. */
export function defaultBackendOrigin(): string {
    return environment.backEndUrl + (environment.backEndPort ? ':' + environment.backEndPort : '');
}

export function backendOrigin(): string {
    return serverChangeable() && chosenOrigin ? chosenOrigin : defaultBackendOrigin();
}

/** Whether the app talks to the build's own server; only that one allowlists provider sign-in. */
export function onDefaultServer(): boolean {
    return backendOrigin() === defaultBackendOrigin();
}

/**
 * The server's address as another program or person must use it. The web app is served by its own
 * server, so there it is the page's origin: the build's address is only ever the hosted service's.
 */
export function publicServerOrigin(): string {
    return packagedApp() ? backendOrigin() : window.location.origin;
}

/**
 * Web must stay relative: Angular's XSRF interceptor attaches `X-XSRF-TOKEN` only to
 * relative same-origin requests and skips absolute `http(s)://` URLs.
 */
export function backendBase(): string {
    return packagedApp()
        ? backendOrigin() + environment.backEndPrefix
        : environment.backEndPrefix;
}

export function backendOriginPattern(): string {
    return new URL(backendOrigin()).origin + '/*';
}

/** The bare host, for messages the user reads. */
export function backendHostLabel(): string {
    return new URL(backendOrigin()).host;
}
