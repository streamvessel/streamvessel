// The `activate` decision, kept out of main.ts so it can be unit-tested without
// importing `electron`.

/**
 * Whether macOS's `activate` (a Dock click, or the first launch itself) should
 * open a window.
 *
 * Only once the whenReady callback has registered every IPC handler and opened
 * its own window. `activate` can fire while that callback is still awaiting
 * `reconcilePostUpdate`, and a window opened then has a preload whose
 * `sendSync` calls answer `undefined` and whose invokes reject: the version
 * reads as missing and `storageEncrypted` as not-false, which hides the
 * "credentials stored unencrypted" warning. Declining is safe because the
 * callback opens the window itself once the handlers exist.
 */
export function shouldCreateWindowOnActivate(ready: boolean, openWindows: number): boolean {
    return ready && openWindows === 0;
}
