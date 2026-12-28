// The main window's webPreferences. Kept out of window.ts so they can be unit-tested without
// importing `electron` (a type-only import compiles away): each one stands between the page and the
// preload bridge.
import type { WebPreferences } from 'electron';
import { RUNTIME_ARGS } from '../shared/ipc-channels';

/** What main knows before the window opens and the preload hands the page (`electronAPI.runtime`). */
export interface RuntimeFacts {
    version: string;
    /** Whether SafeKv encrypts with the OS; false shows the page's plaintext warning. */
    storageEncrypted: boolean;
    /** Whether main serves This PC (`disk/disk-switch.ts`): the preload offers the page its disk only then. */
    diskServed: boolean;
    /** What This PC's Delete moves to here ('the Recycle Bin', 'the Trash'), as main's dialog says it. */
    trashName: string;
}

export function mainWindowPreferences(preload: string, facts: RuntimeFacts) {
    return {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        // Electron's default, stated so it cannot change unseen. True, a file or link dropped
        // anywhere the page does not take it would load in this window, preload and all: a dropped
        // .html replacing the app. A drop target on the page cancels its own drags, so drops into
        // the explorer and between panes are not affected.
        navigateOnDragDrop: false,
        preload,
        // Read by the preload from process.argv, rather than asked for over IPC as the page loads:
        // the window's first, blank document runs the preload too, with no URL the caller check
        // could accept (ipc/caller.ts), and the facts never change while the app runs.
        additionalArguments: [
            `${RUNTIME_ARGS.version}${facts.version}`,
            `${RUNTIME_ARGS.storageEncrypted}${facts.storageEncrypted}`,
            `${RUNTIME_ARGS.diskServed}${facts.diskServed}`,
            `${RUNTIME_ARGS.trashName}${facts.trashName}`,
        ],
    } satisfies WebPreferences;
}
