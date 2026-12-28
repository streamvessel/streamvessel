import log from 'electron-log/main';
import path from 'path';

/**
 * The main process's log, at userData/logs/main.log: what a user can send us when the app
 * misbehaves. electron-log keeps it under 1 MB with one archived copy beside it. Every console call
 * in main/ lands there too, as do uncaught exceptions (still shown in the error box, as before)
 * and unhandled rejections. A rejection raises no box, as before: Electron only prints a warning
 * for one, which a packaged app shows nobody, so this log is now the only trace of it.
 *
 * The path is named rather than left to app.getPath('logs'), which is not under userData on macOS
 * and ignores the --user-data-dir an e2e run starts the app with.
 */
export function startLogging(userData: string): typeof log {
    // Security: a fixed file name inside the app's user-data folder.
    log.transports.file.resolvePathFn = () => path.join(userData, 'logs', 'main.log'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    Object.assign(console, log.functions);
    log.errorHandler.startCatching();
    return log;
}
