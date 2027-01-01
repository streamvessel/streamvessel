import fs from 'node:fs';
import { uninstallEntry } from './windows';

/**
 * The Windows spec installs the real app for the current user, uninstalls it, and leaves its data
 * in %APPDATA% on purpose (that the uninstall keeps it is one of the assertions). So it runs only
 * where that is harmless: asked for by name, with no copy installed already. The Linux spec only
 * runs AppImages and keeps everything under the temp folder, so it needs no such guard; nor does the
 * macOS one, which leaves only the app's key in the login Keychain.
 * No workers guard, unlike ../global-setup.ts: the suite is one serial file.
 */
export default function globalSetup(): void {
    if (process.platform === 'linux') {
        const appImage = process.env['SV_SMOKE_APPIMAGE'] ?? '';
        if (!fs.existsSync(appImage)) throw new Error(`SV_SMOKE_APPIMAGE names no file: '${appImage}'`);
        // The port the AppImages were built for (feed-builder.config.js): no other one reaches them.
        if (!process.env['SV_SMOKE_FEED_PORT']) throw new Error('Set SV_SMOKE_FEED_PORT to the port the AppImages were built for.');
        return;
    }
    if (process.platform === 'darwin') {
        const dmg = process.env['SV_SMOKE_DMG'] ?? '';
        if (!fs.existsSync(dmg)) throw new Error(`SV_SMOKE_DMG names no file: '${dmg}'`);
        return;
    }
    if (process.platform !== 'win32') throw new Error('The installer suite runs only on Windows, Linux and macOS.');
    if (process.env['SV_SMOKE_ALLOW_INSTALL'] !== '1') {
        throw new Error('The installer suite installs the app for this user and leaves its data behind. '
            + 'Set SV_SMOKE_ALLOW_INSTALL=1 to run it, on a throwaway machine (CI does).');
    }
    const installer = process.env['SV_SMOKE_INSTALLER'] ?? '';
    if (!fs.existsSync(installer)) throw new Error(`SV_SMOKE_INSTALLER names no file: '${installer}'`);
    const existing = uninstallEntry();
    if (existing) throw new Error(`${existing.DisplayName} is already installed; uninstall it first.`);
}
