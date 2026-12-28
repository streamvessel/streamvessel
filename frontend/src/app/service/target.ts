import { environment } from '../../environments/environment';

export type Target = 'web' | 'extension' | 'desktop';

/** For analytics and issue reports, which name the target rather than branch on it. */
export function targetName(): Target {
    // The environment files are plain literals, so the field widens to string on the way in.
    return environment.target as Target;
}

/** An installed client rather than a web page: hash routing, an absolute backend URL,
 *  its own menus, and an install moment to measure from. */
export function packagedApp(): boolean {
    return targetName() !== 'web';
}

/** Ships without a backend account — connections are local, login and registration absent. */
export function localOnlyClient(): boolean {
    return targetName() !== 'web';
}

/** The Chrome extension itself: the Web Store, chrome.permissions, the client token. */
export function chromeExtension(): boolean {
    return targetName() === 'extension';
}

/** Opens the welcome page on its own when installed (`background.js`), whether or not anyone is
 *  ready to set anything up, so its home shows that page again until it has been seen. */
export function welcomesOnInstall(): boolean {
    return chromeExtension();
}

/** The Electron app: no WebAuthFlow, and no route from its file:// renderer to the backend. */
export function desktopApp(): boolean {
    return targetName() === 'desktop';
}

/** Starts on the build's server and lets the user sign in to another one instead. */
export function serverChangeable(): boolean {
    return packagedApp();
}
