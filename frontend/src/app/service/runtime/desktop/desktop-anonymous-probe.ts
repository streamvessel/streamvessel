import { Injectable } from '@angular/core';
import { AnonymousProbe, ProbeAnswer } from '../anonymous-probe';
import type {} from './electron-api';

/**
 * `window.electronAPI.probe.get(id, url, headers)`, namespaced under `probe` to match the
 * bridge's existing `{storage, runtime, updater}` shape (§3).
 *
 * A redirect does NOT arrive here as its real status. Measured against the pinned Electron by
 * `e2e/specs/electron-bucket-exposure.spec.ts`, which drives a real `probe:get` at a local
 * server answering `302`: `net.fetch` under `redirect: 'manual'` rejects, and the main-process
 * handler maps that to `{ status: 0, failure: 'network' }`. So a redirected probe is
 * indistinguishable here from a host that would not answer — both read `unknown`, neither reads
 * `private`, and the redirect is never followed. An earlier draft of this comment predicted
 * `unknown` / `status`; that was a guess, and it was wrong. `available` is true.
 *
 * `ipcRenderer.invoke` carries no cancellation of its own — a rejected `signal` can only ask the
 * main process to stop by naming which request, so `get` mints its own correlation id and, on
 * abort, sends it over the separate `probe.cancel` channel rather than passing `signal` itself
 * across the bridge (a live `AbortSignal` is not something `contextBridge` can carry). The
 * listener always comes off again in `finally`, whichever side settles first.
 */
@Injectable()
export class DesktopAnonymousProbe extends AnonymousProbe {
    readonly available = true;

    async get(url: string, headers?: Record<string, string>, signal?: AbortSignal): Promise<ProbeAnswer> {
        const id = crypto.randomUUID();
        const cancel = () => window.electronAPI?.probe?.cancel(id);
        signal?.addEventListener('abort', cancel, { once: true });
        try {
            const answer = await window.electronAPI?.probe?.get(id, url, headers);
            return answer ?? { status: 0, failure: 'blocked' };
        } catch {
            return { status: 0, failure: 'network' };
        } finally {
            signal?.removeEventListener('abort', cancel);
        }
    }
}
