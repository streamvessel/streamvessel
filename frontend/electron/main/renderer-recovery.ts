export interface RendererGone {
    reason: string;
    exitCode: number;
}

export interface RecoveryDeps {
    /** Loads the renderer afresh. */
    reload(): void;
    /** Asks the user after repeated crashes; true means reload once more. */
    offerReload(reason: string): Promise<boolean>;
    quit(): void;
    log(message: string): void;
    now?: () => number;
}

/**
 * What to do when the window's renderer dies: an out-of-memory preview or a lost GPU
 * process otherwise leaves a blank window until the user kills the app. Reload, but only `limit`
 * times within `windowMs`: a renderer that crashes on load would otherwise reload forever, so past
 * that the user chooses between one more try and quitting.
 */
export function rendererRecovery(deps: RecoveryDeps, limit = 3, windowMs = 60_000): (gone: RendererGone) => void {
    const now = deps.now ?? Date.now;
    let recent: number[] = [];
    let asking = false;

    return (gone) => {
        deps.log(`[renderer] process gone: ${gone.reason} (exit code ${gone.exitCode})`);
        // A clean exit is the window closing, not a crash; while the question is open, ask nothing more.
        if (gone.reason === 'clean-exit' || asking) return;

        const t = now();
        recent = recent.filter(at => t - at < windowMs);
        recent.push(t);
        if (recent.length <= limit) {
            deps.reload();
            return;
        }

        asking = true;
        void deps.offerReload(gone.reason).then((again) => {
            asking = false;
            if (!again) {
                deps.quit();
                return;
            }
            recent = [];
            deps.reload();
        }, (err: unknown) => {
            // Or every later crash would be ignored behind a question nobody was asked.
            asking = false;
            deps.log(`[renderer] could not ask about the crash: ${String(err)}`);
        });
    };
}
