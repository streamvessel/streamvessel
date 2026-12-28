import { VIEWER_ORIGIN } from './viewer-protocol';

/**
 * No permission for a frame. Electron grants every permission request and check
 * unless the app says otherwise, and the viewer frames run whatever a crafted file made of a
 * decoder: measured in one, notifications were granted (a native prompt the file could word) and
 * the microphone was not refused. Permissions policy and the sandbox already stop the rest
 * (geolocation, the clipboard, MIDI, popups, top navigation). On desktop the only frames are the
 * viewers', so every request and check from a frame, or from the viewers' scheme, is refused; the
 * app's own window keeps what it had.
 */
export function frameMayUsePermission(details: { isMainFrame?: boolean; requestingUrl?: string }): boolean {
    if (details.isMainFrame !== true) return false;
    return !(details.requestingUrl ?? '').startsWith(`${VIEWER_ORIGIN}/`);
}

/** Electron's session, as much of it as this uses. */
export interface PermissionSession {
    setPermissionRequestHandler(handler: (
        webContents: unknown, permission: string, callback: (granted: boolean) => void,
        details: { isMainFrame?: boolean; requestingUrl?: string },
    ) => void): void;
    setPermissionCheckHandler(handler: (
        webContents: unknown, permission: string, requestingOrigin: string,
        details: { isMainFrame?: boolean; requestingUrl?: string },
    ) => boolean): void;
}

/** Before the first window: a frame's request is refused and its check answers no. */
export function refuseFramePermissions(session: PermissionSession): void {
    session.setPermissionRequestHandler((_webContents, _permission, callback, details) =>
        callback(frameMayUsePermission(details)));
    session.setPermissionCheckHandler((_webContents, _permission, _origin, details) =>
        frameMayUsePermission(details));
}
