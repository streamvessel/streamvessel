import { isRendererIndexUrl } from '../url-guard';

/**
 * The part of Electron's `IpcMainEvent` / `IpcMainInvokeEvent` the check reads. `senderFrame` is
 * null when the frame navigated away or was destroyed before the message was handled, and the
 * getter can throw once the frame is gone.
 */
export interface CallerEvent {
    sender: { mainFrame: unknown };
    senderFrame?: { url: string } | null;
    returnValue?: unknown;
}

/** Whether an IPC message came from someone the main process answers. */
export type CallerCheck = (event: CallerEvent) => boolean;

/**
 * The one caller the main process answers: the window's main frame, on the bundle's `index.html`
 * (whatever its route). Not a subframe, even one on the same URL: the sandboxed viewers
 * (`sv-viewer://pdf`) are subframes, and so is anything markup could inject. Not another page of
 * the bundle, and not a frame Electron can no longer name.
 *
 * The page has no other way in: the preload is the only code that calls `ipcRenderer`, and it runs
 * in the main frame alone. This check is what holds if something else gets to send.
 */
export function rendererCaller(indexHtml: string, platform: string): CallerCheck {
    return event => {
        try {
            const frame = event.senderFrame;
            if (!frame || frame !== event.sender.mainFrame) return false;
            return isRendererIndexUrl(frame.url, indexHtml, platform);
        } catch {
            return false;
        }
    };
}

/** The `ipcMain` methods the handlers register through. */
export interface IpcRegistrar {
    handle(channel: string, fn: (event: any, ...args: any[]) => any): void;
    on(channel: string, fn: (event: any, ...args: any[]) => void): void;
}

/**
 * `ipcMain` with `check` in front of every handler and listener registered through it: what
 * `main.ts` hands every `register*Handlers`, so no handler is registered unchecked.
 *
 * A refused `invoke` rejects in the caller (the handler throws before it runs); a refused `send`
 * is dropped, and a refused `sendSync` answered with `undefined` so the sender does not hang.
 * Either way the handler never runs, and `log` hears the channel and who called, never the
 * arguments, which can be a signed link.
 */
export function guardIpcMain(
    ipcMain: IpcRegistrar,
    check: CallerCheck,
    log: (message: string) => void,
): IpcRegistrar {
    const refuse = (channel: string, event: CallerEvent) =>
        log(`[ipc] refused ${channel} from ${describeCaller(event)}`);
    return {
        handle(channel, fn) {
            ipcMain.handle(channel, (event: CallerEvent, ...args: any[]) => {
                if (!check(event)) {
                    refuse(channel, event);
                    throw new Error(`Refused ${channel}: the call did not come from the app's window.`);
                }
                return fn(event, ...args);
            });
        },
        on(channel, fn) {
            ipcMain.on(channel, (event: CallerEvent, ...args: any[]) => {
                if (!check(event)) {
                    refuse(channel, event);
                    // A plain property on an asynchronous message's event, harmless there.
                    event.returnValue = undefined;
                    return;
                }
                fn(event, ...args);
            });
        },
    };
}

/** Who called, for the log: the frame's URL without its query or hash, which can carry tokens. */
function describeCaller(event: CallerEvent): string {
    try {
        const frame = event.senderFrame;
        if (!frame) return 'no frame';
        const where = frame.url.split(/[?#]/)[0] || '(no URL)';
        return frame === event.sender.mainFrame ? where : `a subframe at ${where}`;
    } catch {
        return 'a frame that is gone';
    }
}
