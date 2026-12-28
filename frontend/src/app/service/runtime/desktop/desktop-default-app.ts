import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { DefaultApp } from '../default-app';

/**
 * The main process writes the copy and opens it (`electron/main/ipc/default-app.ts`). An
 * `AbortSignal` cannot cross the bridge, so a copy is named by an id, which `cancel` sends.
 */
@Injectable()
export class DesktopDefaultApp extends DefaultApp {
    readonly available = !!window.electronAPI?.defaultApp;

    open(source: string | Blob, name: string, onProgress?: (copied: number) => void): Observable<void> {
        return new Observable<void>(subscriber => {
            const api = window.electronAPI.defaultApp;
            const id = crypto.randomUUID();
            const stopListening = api.onProgress((of, copied) => {
                if (of === id && typeof source === 'string') { onProgress?.(copied); }
            });
            let copying = false;
            const copy = async (): Promise<void> => {
                const sent = typeof source === 'string' ? source : new Uint8Array(await source.arrayBuffer());
                if (subscriber.closed) { return; }
                copying = true;
                try { await api.open(id, sent, name); } finally { copying = false; }
            };
            copy().then(() => {
                subscriber.next();
                subscriber.complete();
            }, error => subscriber.error(error));
            return () => {
                stopListening();
                if (copying) { api.cancel(id); }
            };
        });
    }
}
