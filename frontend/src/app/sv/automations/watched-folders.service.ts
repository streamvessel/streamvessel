import { Injectable } from '@angular/core';
import { ServerFeatures } from '../../service/server-config/server-features.service';
import { Observable, Subject, catchError, map, merge, of, shareReplay, startWith, switchMap } from 'rxjs';
import { AuthService } from '../../service/auth.service';

const STALE_MS = 60_000;
import { Automation } from './automation';
import { AutomationApiService } from './automation-api.service';

/**
 * Which folders are watched, for the Explorer's lightning marker. All rows share one cached
 * listing, so a folder with many rows costs one request.
 */
@Injectable({ providedIn: 'root' })
export class WatchedFoldersService {

    private automations$?: Observable<Automation[]>;
    private readonly stale = new Subject<void>();
    /** When the last listing was requested. Set at request time so rows asking meanwhile don't restart it. */
    private askedAt = 0;

    constructor(private api: AutomationApiService, private server: ServerFeatures, private auth: AuthService) {
    }

    /** Automations watching exactly this folder (absolute key; '' for the bucket root). */
    watching(connectionId: string, bucket: string, folderId: string): Observable<Automation[]> {
        if (!this.server.shown('automations')) return of([]);
        const prefix = folderId && !folderId.endsWith('/') ? folderId + '/' : folderId;
        return this.all().pipe(map(list => list.filter(a =>
            a.connectionId === connectionId && a.bucket === bucket && (a.prefix ?? '') === prefix)));
    }

    private all(): Observable<Automation[]> {
        // Refresh when older than a minute, to pick up automations made elsewhere (n8n, an agent).
        if (this.automations$ && Date.now() - this.askedAt > STALE_MS) this.stale.next();
        // Restart on every sign-in or sign-out, so one account's automations never show for another.
        this.automations$ ??= this.auth.sessionKey$.pipe(
            switchMap(session => session === null ? of<Automation[]>([]) : this.listings()),
            shareReplay({ bufferSize: 1, refCount: false }));
        return this.automations$;
    }

    private listings(): Observable<Automation[]> {
        this.askedAt = 0;
        return merge(of(undefined), this.api.changed$, this.stale).pipe(
            switchMap(() => {
                this.askedAt = Date.now();
                return this.api.list().pipe(
                    map(page => page.items),
                    // On failure show no markers, and retry only after STALE_MS: retrying at once
                    // would send one failing request per folder row.
                    catchError(() => of<Automation[]>([])));
            }),
            startWith<Automation[]>([]));
    }
}
