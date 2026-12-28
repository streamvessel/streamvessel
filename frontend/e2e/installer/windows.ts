import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const load = createRequire(__filename);
const builder = load('../../electron/builder.config.js') as { productName: string; extraMetadata: { name: string } };
export const PRODUCT_NAME = builder.productName;
/** Electron names the userData folder after package.json's productName, else its name; the build sets only the name. */
export const PACKAGE_NAME = builder.extraMetadata.name;
const appPackage = load('../../electron/package.json') as { version: string; dependencies: Record<string, string> };
export const APP_VERSION = appPackage.version;
/** What the main process requires; packed into app.asar. */
export const APP_DEPENDENCIES = Object.keys(appPackage.dependencies);
/** The web app's dependencies, which the bundled renderer already carries and app.asar must not. */
export const WEB_DEPENDENCIES = Object.keys((load('../../package.json') as { dependencies: Record<string, string> }).dependencies);
export const EXE = `${PRODUCT_NAME}.exe`;

/**
 * The top-level packages in an asar's node_modules, read from its header: a pickle of the size of
 * the next one, then a pickle holding the JSON file tree.
 */
export function asarModules(asar: string): string[] {
    // Security: reads the app.asar of the build under test.
    const fd = fs.openSync(asar, 'r'); // nosec
    try {
        const sizes = Buffer.alloc(16);
        fs.readSync(fd, sizes, 0, 16, 0);
        const json = Buffer.alloc(sizes.readUInt32LE(12));
        fs.readSync(fd, json, 0, json.length, 16);
        type Dir = { files?: Record<string, Dir> };
        const modules = (JSON.parse(json.toString('utf-8')) as Dir).files?.['node_modules']?.files ?? {};
        return Object.entries(modules).flatMap(([name, entry]) => name.startsWith('@')
            ? Object.keys(entry.files ?? {}).map(scoped => `${name}/${scoped}`)
            : [name]);
    } finally {
        fs.closeSync(fd);
    }
}

/** What the NSIS installer records for a per-user install: InstallLocation under HKCU\Software\<guid>, the rest under the Uninstall key of the same name. */
export interface UninstallEntry {
    DisplayName: string;
    DisplayVersion: string;
    InstallLocation: string;
    QuietUninstallString: string;
}

function powershell(script: string): string {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf-8',
    }).trim();
}

/** The app's entry under HKCU, or null when it is not installed for this user. */
export function uninstallEntry(): UninstallEntry | null {
    const json = powershell(
        // A user who has never installed anything per-user has no Uninstall key at all.
        '$e = Get-ChildItem HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall -ErrorAction SilentlyContinue'
        + ' | Get-ItemProperty -ErrorAction SilentlyContinue'
        + ` | Where-Object { $_.DisplayName -like '${PRODUCT_NAME}*' } | Select-Object -First 1;`
        + ' if ($e) { [pscustomobject]@{'
        + ' DisplayName = $e.DisplayName; DisplayVersion = $e.DisplayVersion; QuietUninstallString = $e.QuietUninstallString;'
        + ' InstallLocation = (Get-ItemProperty -ErrorAction SilentlyContinue "HKCU:\\Software\\$($e.PSChildName)").InstallLocation'
        + ' } | ConvertTo-Json -Compress };'
        // A suppressed error still fails the pipeline, and -Command exits 1 on that.
        + ' exit 0',
    );
    return json ? JSON.parse(json) as UninstallEntry : null;
}

/** A shell folder of this user's: 'Desktop', 'Programs' (the Start Menu's), 'ApplicationData'. */
export function shellFolder(name: 'Desktop' | 'Programs' | 'ApplicationData'): string {
    return powershell(`[Environment]::GetFolderPath('${name}')`);
}

/** The file a .lnk opens. */
export function shortcutTarget(lnk: string): string {
    return powershell(`(New-Object -ComObject WScript.Shell).CreateShortcut('${lnk}').TargetPath`);
}

/**
 * Runs an NSIS installer the way a scripted install does: silently, for this user only, into
 * `dir`. /D= must come last and takes no quotes, so `dir` must not contain a space.
 */
export function installSilently(installer: string, dir: string): void {
    if (dir.includes(' ')) throw new Error(`/D= cannot take a path with a space: ${dir}`);
    const result = spawnSync(installer, ['/S', '/currentuser', `/D=${dir}`], { stdio: 'inherit' });
    if (result.status !== 0) throw new Error(`${path.basename(installer)} exited ${result.status}`);
}

/** Starts the uninstaller the registry names. It copies itself to %TEMP% and returns at once. */
export function startUninstall(entry: UninstallEntry): void {
    // Verbatim, or Node escapes the command's own quotes and cmd cannot find the exe.
    const result = spawnSync('cmd.exe', ['/d', '/s', '/c', `"${entry.QuietUninstallString}"`], {
        stdio: 'inherit', windowsVerbatimArguments: true,
    });
    if (result.status !== 0) throw new Error(`the uninstaller exited ${result.status}`);
}

export function isAppRunning(): boolean {
    // CSV: the table format cuts the image name to 25 characters.
    const out = execFileSync('tasklist.exe', ['/FI', `IMAGENAME eq ${EXE}`, '/FO', 'CSV', '/NH'], { encoding: 'utf-8' });
    return out.toLowerCase().includes(`"${EXE.toLowerCase()}"`);
}

/**
 * Stops every copy of the app: asks its windows to close, forces what is left after `graceMs`, and
 * waits until none is running. The copy an update relaunches refuses anything but /F.
 */
export async function stopApp(graceMs = 15_000): Promise<void> {
    const sleep = () => new Promise(resolve => setTimeout(resolve, 500));
    spawnSync('taskkill.exe', ['/IM', EXE], { stdio: 'inherit' });
    for (const deadline = Date.now() + graceMs; isAppRunning() && Date.now() < deadline;) await sleep();
    if (!isAppRunning()) return;
    spawnSync('taskkill.exe', ['/F', '/T', '/IM', EXE], { stdio: 'inherit' });
    for (const deadline = Date.now() + 15_000; isAppRunning();) {
        if (Date.now() > deadline) throw new Error(`${EXE} still runs after taskkill /F`);
        await sleep();
    }
}
