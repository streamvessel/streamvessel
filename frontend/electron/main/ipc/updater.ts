import { EventEmitter } from 'events';
import { Channels, UpdateCheckOutcome, UpdaterStatusEvent } from '../../shared/ipc-channels';
import type { IpcRegistrar } from './caller';

/** electron-updater's answer to a check; null when the app is not packaged and never checks. */
interface CheckResult {
    isUpdateAvailable: boolean;
    updateInfo: { version: string };
}

interface AutoUpdaterLike extends EventEmitter {
    allowPrerelease: boolean;
    autoDownload: boolean;
    disableDifferentialDownload: boolean;
    readonly currentVersion: { version: string };
    quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
    checkForUpdatesAndNotify(): Promise<unknown>;
    checkForUpdates(): Promise<CheckResult | null>;
}

// Nothing buffers a broadcast. The updater is registered — and its first check
// started — before the window exists, and the renderer only subscribes once
// Angular has booted, so on a fast connection `update-downloaded` can fire with
// no receiver and be lost until the 6h interval comes round. Latch the last
// status and let the renderer pull it when it subscribes.
let lastStatus: UpdaterStatusEvent | null = null;

interface BrowserWindowLike {
    webContents: { send(channel: string, payload: unknown): void };
}

interface BrowserWindowClassLike {
    getAllWindows(): BrowserWindowLike[];
}

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

/** An HTTP failure's message carries the response headers on the lines below; the log keeps them all. */
export function briefMessage(err: unknown): string {
    const first = String(err instanceof Error ? err.message : err).split('\n')[0].trim();
    return first.length > 200 ? `${first.slice(0, 199)}…` : first;
}

export function registerUpdaterHandlers(
    autoUpdater: AutoUpdaterLike,
    ipc: IpcRegistrar,
    BrowserWindow: BrowserWindowClassLike,
    periodicCheckMs: number = SIX_HOURS_MS,
    platform: NodeJS.Platform = process.platform,
    openDownloadPage: () => void = () => undefined,
): void {
    lastStatus = null;
    // Squirrel.Mac installs an update only under the running app's code-signing identity, and an
    // ad-hoc signature is a new one in every build (electron/README.md, "Signing"). So a Mac only
    // looks, and offers the new version as a download.
    const manual = platform === 'darwin' ? { manual: true as const } : {};
    autoUpdater.autoDownload = platform !== 'darwin';
    const broadcast = (event: UpdaterStatusEvent) => {
        lastStatus = event;
        for (const win of BrowserWindow.getAllWindows()) {
            win.webContents.send(Channels.UpdaterStatus, event);
        }
    };

    autoUpdater.on('checking-for-update', () => broadcast({ state: 'checking' }));
    autoUpdater.on('update-available', (info: { version: string }) => broadcast({ state: 'available', version: info.version, ...manual }));
    autoUpdater.on('update-downloaded', (info: { version: string }) => broadcast({ state: 'downloaded', version: info.version }));
    // Labelled by where electron-updater raised it, not by what else is running: a check can fail
    // while a download is in flight. Only checkForUpdates prefixes its errors this way.
    autoUpdater.on('error', (err: Error, detail?: string) => broadcast({
        state: 'error',
        message: briefMessage(err),
        during: detail?.startsWith('Cannot check for updates') ? 'check' : 'download',
    }));

    // Shown, the assisted installer waits on its Finish page; silent, it relaunches only
    // when told to (app-builder-lib's installSection.nsh). The "updated to vX" toast lasts
    // 60 s from the click, so the app must come back unasked.
    ipc.handle(Channels.UpdaterApply, () => {
        if (platform === 'darwin') openDownloadPage();
        else autoUpdater.quitAndInstall(true, true);
    });
    ipc.handle(Channels.UpdaterGetStatus, () => lastStatus);
    // A found update starts downloading as any check's would, and ends in update-downloaded; on a
    // Mac it ends here.
    ipc.handle(Channels.UpdaterCheck, async (): Promise<UpdateCheckOutcome> => {
        try {
            const result = await autoUpdater.checkForUpdates();
            if (!result) return { state: 'unsupported' };
            // Not the feed's version for `current`: a staged rollout or an rc install is not on it.
            return result.isUpdateAvailable
                ? { state: 'available', version: result.updateInfo.version, ...manual }
                : { state: 'current', version: autoUpdater.currentVersion.version };
        } catch (err) {
            return { state: 'error', message: briefMessage(err) };
        }
    });

    // electron-updater turns this on for a pre-release build (0.1.1-rc.1), which would then
    // look only for pre-releases of the same kind. Off, it follows the latest stable release,
    // which is newer than any rc of the same version.
    autoUpdater.allowPrerelease = false;
    // A Windows release has no .blockmap file, so looking for one would only log a failure before
    // the full download. An AppImage carries its block map inside, and downloads what changed.
    autoUpdater.disableDifferentialDownload = platform === 'win32';
    autoUpdater.checkForUpdatesAndNotify().catch(() => { /* swallow; error event will fire */ });
    setInterval(() => {
        autoUpdater.checkForUpdates().catch(() => { /* swallow; error event will fire */ });
    }, periodicCheckMs).unref();
}
