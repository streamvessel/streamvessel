import { Injectable } from '@angular/core';
import { HttpContext } from '@angular/common/http';
import { Observable, catchError, map, of } from 'rxjs';
import { AbstractApiService } from '../abstract-api-service';
import { SKIP_RETRY } from '../../../../interceptors/http-context-tokens';
import { McpTokenScope } from '../dto/McpToken';

/** The place an app that signs in by itself should start on, as the server holds it. */
export interface SuggestedPlace {
    connectionId: string;
    bucket?: string | null;
    keyPrefix?: string | null;
}

interface ServerHint extends SuggestedPlace {
    expiresAt?: string;
}

/**
 * The folder the share dialog suggests to Claude.ai or ChatGPT: their sign-in screen opens on it.
 * The address they open carries only what the app sends, so the folder waits on the server for 15
 * minutes (`/api/mcp/suggested-place`). It can only narrow what the sign-in grants, so a stale one
 * does no harm.
 */
@Injectable({ providedIn: 'root' })
export class SuggestedPlaceService extends AbstractApiService {

    API_ROUTE = '/mcp/suggested-place';

    /** Saves the place for 15 minutes, replacing any earlier one: true once saved, false if it failed. */
    suggest(place: McpTokenScope): Observable<boolean> {
        return this.http.put<void>(this.getApiRoute(), placeOf(place), { context: new HttpContext().set(SKIP_RETRY, true) })
            .pipe(map(() => true), catchError(() => of(false)));
    }

    /** The place suggested within the last 15 minutes, or null. */
    read(now: number = Date.now()): Observable<SuggestedPlace | null> {
        return this.http.get<ServerHint | null>(this.getApiRoute()).pipe(
            map(hint => hint?.connectionId && !(hint.expiresAt && Date.parse(hint.expiresAt) <= now) ? placeOf(hint) : null),
            catchError(() => of(null)));
    }

    /** Forgets the place. Never fails. */
    clear(): Observable<void> {
        return this.http.delete<void>(this.getApiRoute(), { context: new HttpContext().set(SKIP_RETRY, true) }).pipe(
            map(() => undefined), catchError(() => of(undefined)));
    }
}

function placeOf(place: SuggestedPlace): SuggestedPlace {
    return {
        connectionId: place.connectionId,
        ...(place.bucket ? { bucket: place.bucket } : {}),
        ...(place.bucket && place.keyPrefix ? { keyPrefix: place.keyPrefix } : {}),
    };
}
