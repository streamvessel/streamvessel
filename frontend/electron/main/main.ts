import { app, BrowserWindow, dialog, ipcMain, Menu, MessageChannelMain, nativeImage, net, protocol, shell, utilityProcess, webContents } from 'electron';
import { autoUpdater } from 'electron-updater';
import path from 'path';
import { SafeKv } from './storage/safe-kv';
import { safeStorageEncryptor } from './storage/safe-storage-encryptor';
import { plaintextEncryptor } from './storage/encryptor';
import { keychainRefused } from './storage/keychain';
import { registerUpdaterHandlers } from './ipc/updater';
import { registerProbeHandlers } from './ipc/probe';
import { clearOpenedCopies, registerDefaultAppHandlers } from './ipc/default-app';
import { registerDownloadsHandlers } from './ipc/downloads';
import { registerSignInHandlers } from './ipc/sign-in';
import { registerMenuHandlers } from './menu';
import { openWindowBeforeStore } from './open-window';
import { guardIpcMain, rendererCaller } from './ipc/caller';
import { shouldCreateWindowOnActivate } from './activate';
import { configureSession, createMainWindow, openExternally, rendererIndex, rendererRoot } from './window';
import type { RuntimeFacts } from './web-preferences';
import { handleViewerScheme, registerViewerScheme } from './viewer-protocol';
import { startLogging } from './logging';
import { startupSteps } from './startup-log';
import { appUserModelId, displayName, downloadPage } from './app-identity';
import { startedByAppImageUpdate, waitForInstanceLock } from './instance-lock';
import { diskSwitchOn } from './disk/disk-switch';
import { binOf } from './disk/recycle-bin';
import { startDisk } from './disk/start-disk';
import { PLAIN_ICON_SIZE, plainIconBitmap, startOsDrag } from './disk/disk-drag';
import { SVFILE_PRIVILEGED } from './disk/svfile-protocol';
import { DISK_JOURNAL_ARG } from '../shared/disk';

// This PC: off in every release (disk/disk-switch.ts). Read once, before app.ready,
// since the scheme it brings must join the one registration below.
const diskOn = diskSwitchOn({ platform: process.platform, isPackaged: app.isPackaged, env: process.env });

// Electron takes a privileged scheme only before app.ready, which start() can come after: an
// AppImage update's copy waits for the instance lock below.
registerViewerScheme(protocol, diskOn ? [SVFILE_PRIVILEGED] : []);

// A second instance would open its own SafeKv over the same storage.json; the
// write queue is per-process, so the two would clobber each other's snapshots
// and silently drop connections. Hand the launch to the running window instead.
//
// Everything else is in start(): app.quit() is asynchronous and module
// evaluation does NOT stop at it, so a bare `if (…) app.quit()` would let the
// losing instance go on to register handlers and run its whenReady callback —
// opening the very second SafeKv this lock exists to prevent.
//
// The one launch that waits is the copy an AppImage update starts, which
// electron-updater runs before this app has quit: handed off, the update
// would close the app and open nothing.
if (app.requestSingleInstanceLock()) {
    start();
} else if (startedByAppImageUpdate(process.env)) {
    void waitForInstanceLock(() => app.requestSingleInstanceLock()).then(held => {
        if (held) return start();
        // The only trace of an update that closed the app and opened nothing.
        startLogging(app.getPath('userData')).warn('[app] the updated copy gave up waiting for the old one to quit');
        app.quit();
    });
} else {
    app.quit();
}

function start(): void {
    const log = startLogging(app.getPath('userData'));
    const step = startupSteps(line => log.info(line));
    autoUpdater.logger = log;
    log.info(`[app] ${app.getVersion()} started`);
    step('updater loaded');

    const modelId = process.platform === 'win32' ? appUserModelId(app.getAppPath()) : undefined;
    if (modelId) app.setAppUserModelId(modelId);

    // The GPU and utility processes; the window's renderer is window.ts's to recover.
    app.on('child-process-gone', (_event, details) => {
        log.warn(`[app] ${details.type} process gone: ${details.reason} (exit code ${details.exitCode})`);
    });

    // Set once the whenReady callback has opened its window; see shouldCreateWindowOnActivate.
    let ready = false;
    // What every window's preload hands the page; fixed once the store is open.
    let facts: RuntimeFacts;
    const openWindowIfNone = () => {
        if (shouldCreateWindowOnActivate(ready, BrowserWindow.getAllWindows().length)) createMainWindow(facts);
    };

    const showApp = () => {
        const [win] = BrowserWindow.getAllWindows();
        if (win) {
            if (win.isMinimized()) win.restore();
            win.focus();
        } else {
            openWindowIfNone();
        }
    };
    app.on('second-instance', showApp);

    // Every handler is registered through this, never on ipcMain itself: it answers the app's own
    // window and no one else (ipc/caller.ts), which matters most for downloads:save, where main
    // fetches a link and writes a file.
    const ipc = guardIpcMain(ipcMain, rendererCaller(rendererIndex(), process.platform), message => log.warn(message));

    // Fire-and-forget: a rejection here is written to main.log (logging.ts);
    // Electron itself only warns on stderr.
    void app.whenReady().then(async () => {
        step('app ready');
        // The About box; Linux shows only what is set here.
        const name = displayName(app.getAppPath());
        app.setAboutPanelOptions({ applicationName: name, applicationVersion: app.getVersion() });
        registerMenuHandlers({
            ipc,
            Menu,
            BrowserWindow,
            focusedWebContents: () => webContents.getFocusedWebContents(),
            platform: process.platform,
            isPackaged: app.isPackaged,
            appName: name,
            openWindow: openWindowIfNone,
        });

        const storeFile = path.join(app.getPath('userData'), 'storage.json');
        const usingSafeStorage = safeStorageEncryptor.isAvailable();
        if (keychainRefused(process.platform, usingSafeStorage, storeFile)) {
            log.warn('[SafeKv] no access to the Keychain; quitting rather than starting without the stored connections');
            await dialog.showMessageBox({
                type: 'warning',
                message: `${name} needs its Keychain item`,
                detail: 'Your saved connections are encrypted with a key in your Keychain, and macOS did not let the app read it. '
                    + 'Open the app again and choose Always Allow. macOS asks once after each update.',
                buttons: ['Quit'],
            });
            app.quit();
            return;
        }
        if (!usingSafeStorage) {
            console.warn('[SafeKv] safeStorage unavailable — falling back to plaintext on-disk store');
        }
        const encryptor = usingSafeStorage ? safeStorageEncryptor : plaintextEncryptor;
        const kv = new SafeKv(storeFile, encryptor);
        step('store opened');

        await openWindowBeforeStore({
            kv,
            version: app.getVersion(),
            ipc,
            BrowserWindow,
            openWindow: () => {
                // A Mac build cannot install an update itself (electron/README.md, "Signing").
                const openDownloadPage = process.platform !== 'darwin' ? undefined : () => {
                    const page = downloadPage(app.getAppPath());
                    if (page) openExternally(page);
                    else log.warn('[updater] this build names no download page');
                };
                registerUpdaterHandlers(autoUpdater, ipc, BrowserWindow, undefined, process.platform, openDownloadPage);
                registerProbeHandlers(ipc, net.fetch);
                registerDownloadsHandlers(ipc, () => app.getPath('downloads'), (url) => net.fetch(url));
                // `shell` looked up on each call, so the e2e suite can stand in for the browser.
                registerSignInHandlers(ipc, { openExternal: url => shell.openExternal(url), showApp });
                const openedCopies = path.join(app.getPath('userData'), 'opened');
                // Not waited for: the window need not wait on a delete. A copy made meanwhile does.
                const cleared = clearOpenedCopies(openedCopies).catch(err => log.warn('[default-app] could not remove old copies', err));
                registerDefaultAppHandlers(ipc, openedCopies, (url, init) => net.fetch(url, init), (file) => shell.openPath(file), cleared);
                if (diskOn) {
                    startDisk({
                        ipc,
                        protocol,
                        fork: () => utilityProcess.fork(path.join(__dirname, 'disk', 'disk-process.js'), [`${DISK_JOURNAL_ARG}${path.join(app.getPath('userData'), 'disk-writes')}`], {
                            serviceName: 'Stream Vessel disk',
                            // A dead network drive holds a libuv thread; more of them keep the rest moving.
                            env: { ...process.env, UV_THREADPOOL_SIZE: '16' },
                            stdio: 'ignore',
                        }),
                        channel: () => new MessageChannelMain(),
                        shell,
                        // Looked up on each call, so the e2e suite can answer the dialog.
                        ask: options => {
                            const window = BrowserWindow.getFocusedWindow();
                            return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
                        },
                        getPath: name => app.getPath(name as Parameters<typeof app.getPath>[0]),
                        platform: process.platform,
                        pinsFile: path.join(app.getPath('userData'), 'disk-pins.json'),
                        // Main's own picker, looked up on each call so the e2e suite can answer it.
                        pickFolder: async () => {
                            const window = BrowserWindow.getFocusedWindow();
                            const options: Electron.OpenDialogOptions = { title: 'Add a folder to This PC', properties: ['openDirectory'] };
                            const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
                            return picked.canceled ? undefined : picked.filePaths[0];
                        },
                        // The registrar's senders are WebContents.
                        dragOut: (sender, files) => void startOsDrag<Electron.NativeImage>(sender as unknown as Electron.WebContents, files, {
                            fileIcon: file => app.getFileIcon(file, { size: 'normal' }),
                            plainIcon: () => nativeImage.createFromBitmap(plainIconBitmap(), { width: PLAIN_ICON_SIZE, height: PLAIN_ICON_SIZE }),
                        }),
                    });
                    log.info('[disk] This PC is served');
                }
                step('handlers registered');

                configureSession();
                handleViewerScheme(protocol, rendererRoot());
                facts = { version: app.getVersion(), storageEncrypted: usingSafeStorage, diskServed: diskOn, trashName: binOf(process.platform) };
                createMainWindow(facts);
                step('window created');
                ready = true;
            },
        });
        step('store reconciled');
    });

    app.on('window-all-closed', () => {
        if (process.platform !== 'darwin') app.quit();
    });

    app.on('activate', openWindowIfNone);
}
