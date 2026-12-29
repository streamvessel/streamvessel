// electron/builder.config.js
const path = require('path');

// This is the community desktop app. Its appId, productName and package name differ from
// the official app's so the two install side by side: Windows keys the install and uninstall
// entries on the appId, the install folder and shortcuts are named after the product, and
// Electron names the userData folder (storage.json, the single-instance lock) after
// extraMetadata.name, since the packaged package.json has no productName. The official build
// overrides all three, and `publish`.

const appId = 'com.streamvessel.desktop.community';
const packageName = 'stream-vessel-community';
const productName = 'Stream Vessel Community';

/** @type {import('electron-builder').Configuration} */
module.exports = {
    appId,
    productName,
    // The app is electron/, not the project root, so only electron/package.json's dependencies
    // are packed (README, "Packaging (Windows)").
    //
    // The asar mirrors the project root's layout below it, dist/electron beside the compiled
    // main, so window.ts finds the renderer at getAppPath()/dist/electron both packaged and
    // run with `electron .` from the root.
    directories: {
        app: __dirname,
        output: path.join(__dirname, '..', 'release'),
    },
    files: [
        'dist-main/**/*',
        'package.json',
        '!**/*.map',
        '!**/*.ts',
        // A FileSet takes only its own filter; the patterns above do not reach it.
        { from: '../dist/electron', to: 'dist/electron', filter: ['**/*', '!**/*.map', '!**/*.ts'] },
    ],
    // The licences beside the executable, outside the asar, where an installed copy can read them
    // (AGPL §4). The renderer build carries the same three files, but only inside the asar.
    extraFiles: [
        // Absolute: extraFiles resolves a relative `from` against the project directory, not
        // directories.app, and skips a missing source with only a log line.
        { from: path.join(__dirname, '..', 'LICENSE'), to: 'LICENSE' },
        { from: path.join(__dirname, '..', 'LICENSE_ENTERPRISE'), to: 'LICENSE_ENTERPRISE' },
        { from: path.join(__dirname, '..', 'NOTICE'), to: 'NOTICE' },
    ],
    extraMetadata: {
        name: packageName,
        // main.ts sets this as the process's AppUserModelID; an override of appId must override it too.
        appUserModelId: appId,
        // Electron's app id (Wayland) and WM_CLASS (X11) on Linux, which the desktop matches to
        // the .desktop entry for the window's icon and taskbar grouping (linux.syncDesktopName).
        desktopName: `${packageName}.desktop`,
        // The name Help › About shows (main/app-identity.ts displayName); productName does not reach it.
        displayName: productName,
    },
    win: {
        target: [{ target: 'nsis', arch: ['x64'] }],
        artifactName: 'Stream-Vessel-Windows-Setup-${version}.${ext}',
        // Also the installer's and uninstaller's icon: nsis.installerIcon /
        // uninstallerIcon default to this.
        icon: path.join(__dirname, 'resources', 'icon.ico'),
        // Unsigned on purpose, and so no publisherName: with one, electron-updater
        // checks each update's signature and refuses every unsigned one
        // (electron/README.md, "Signing").
    },
    nsis: {
        oneClick: false,
        perMachine: false,
        allowToChangeInstallationDirectory: true,
        deleteAppDataOnUninstall: false,
        // Updates download the whole installer (README, "Updates"), so no .blockmap is written.
        differentialPackage: false,
    },
    linux: {
        // AppImage only: the one Linux format electron-updater replaces in place, without root.
        // It also writes latest-linux.yml beside it.
        target: [{ target: 'AppImage', arch: ['x64'] }],
        // No version in the name, so an update overwrites the file (README, "Packaging (Linux)").
        artifactName: 'Stream-Vessel-Linux.${ext}',
        // <size>x<size>.png, the frames of icon.ico.
        icon: path.join(__dirname, 'resources', 'icons'),
        category: 'Utility',
        synopsis: 'A file manager for your own S3-compatible storage',
        syncDesktopName: true,
    },
    toolsets: {
        // The static AppImage runtime: no libfuse2 (README, "Packaging (Linux)").
        appimage: '1.0.3',
    },
    // Also the update feed: electron-builder writes it into app-update.yml, which
    // electron-updater reads at runtime, so installed apps follow the public releases.
    // The release workflow uploads the files itself; releaseType only keeps a hand-run
    // --publish to a draft.
    publish: {
        provider: 'github',
        owner: 'streamvessel',
        repo: 'streamvessel',
        releaseType: 'draft',
    },
    asar: true,
};
