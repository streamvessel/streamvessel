import fs from 'fs';
import path from 'path';

/**
 * The Windows AppUserModelID the installer gave the app's shortcuts: builder.config.js stamps its
 * appId into the packaged package.json. Windows shows a notification only for an id with a
 * Start Menu shortcut, and a process started otherwise than from a shortcut (by an update's
 * relaunch, say) has another id unless it sets this one. Undefined when not packaged.
 */
export function appUserModelId(appPath: string): string | undefined {
    return stampedField(appPath, 'appUserModelId');
}

export const DEFAULT_DISPLAY_NAME = 'Stream Vessel';

/**
 * The product's name as people read it, for Help › About: builder.config.js stamps it into the
 * packaged package.json as `displayName`. `app.name` will not do, since the packaged package.json
 * carries no productName and Electron falls back to the package name, stream-vessel-community.
 */
export function displayName(appPath: string): string {
    return stampedField(appPath, 'displayName') ?? DEFAULT_DISPLAY_NAME;
}

/**
 * The page a Mac's user downloads a new version from, stamped by builder.config.js. Undefined when
 * not packaged, or for anything but an https address.
 */
export function downloadPage(appPath: string): string | undefined {
    const page = stampedField(appPath, 'downloadPage');
    return page?.startsWith('https://') ? page : undefined;
}

function stampedField(appPath: string, field: 'appUserModelId' | 'displayName' | 'downloadPage'): string | undefined {
    try {
        // Security: a fixed file name inside the app's own folder.
        const pkg = JSON.parse(fs.readFileSync(path.join(appPath, 'package.json'), 'utf-8')) as Record<string, unknown>; // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
        const value = pkg[field];
        return typeof value === 'string' && value ? value : undefined;
    } catch {
        return undefined;
    }
}
