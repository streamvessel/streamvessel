// Waiting for the single-instance lock, kept out of main.ts so it can be unit-tested without
// importing `electron`.

/**
 * Whether this launch is the copy "Update now" started. electron-updater's AppImageUpdater starts
 * the new file before the old app has quit, and marks that launch with APPIMAGE_SILENT_INSTALL.
 * An update installed on quit instead runs the new file with APPIMAGE_EXIT_AFTER_INSTALL and waits
 * for it; AppRun then exits without starting the app, and the check here is a backstop.
 */
export function startedByAppImageUpdate(env: NodeJS.ProcessEnv): boolean {
    return env['APPIMAGE_SILENT_INSTALL'] === 'true' && env['APPIMAGE_EXIT_AFTER_INSTALL'] !== 'true';
}

/**
 * Asks for the lock until it is granted or `timeoutMs` has passed. Each refusal raises
 * `second-instance` in the app holding it, which is quitting and does no harm with it.
 */
export async function waitForInstanceLock(
    request: () => boolean,
    timeoutMs = 15_000,
    everyMs = 200,
    sleep: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)),
): Promise<boolean> {
    for (let waited = 0; waited < timeoutMs; waited += everyMs) {
        await sleep(everyMs);
        if (request()) return true;
    }
    return false;
}
