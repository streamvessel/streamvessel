import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable, tap } from 'rxjs';
import { backendBase } from '../../../service/backend-url';
import { backendErrorCode } from '../../../service/backend-error-code';
import type { BucketVersioningChange } from '../panel/api/assistant-api.types';
import { BucketVersioningStore } from '../../storage-manager/service/bucket-versioning-store.service';

/** A recipient's request that the owner turn on versioning (the server's `OpenVersioningRequest`). */
export interface OpenVersioningRequest {
    id: string;
    connectionId: string;
    bucket: string;
    requesterEmail: string | null;
    sentAt: string;
}

export function versioningUrl(connectionId: string): string {
    return `${backendBase()}/api/s3/connections/${encodeURIComponent(connectionId)}/versioning`;
}

export const DEFAULT_OLD_VERSION_DAYS = 30;
export const MAX_OLD_VERSION_DAYS = 3650;

/** Days typed by the user, as sent: a whole number from 1 to the most, the default when empty. */
export function clampOldVersionDays(days: number | null | undefined): number {
    return Math.max(1, Math.min(MAX_OLD_VERSION_DAYS, Math.round(days || DEFAULT_OLD_VERSION_DAYS)));
}

/** Said wherever versioning is turned on: the owner's page and the assistant's card. */
export const VERSIONING_WARNING = 'Once on, versioning can be suspended but never fully turned off. Old versions use storage '
    + 'space (and may cost money) until they are removed.';

export const NO_VERSIONING_TO_TURN_ON = 'This storage has no versioning, so it cannot be turned on.';

/** The server's refusal of turning versioning on in a storage that has none (its 501). */
export function isVersioningNotSupported(error: HttpErrorResponse): boolean {
    return backendErrorCode(error.error) === 'VersioningNotSupported';
}

/** Outside the lazy panel: the owner sees requests on the Connections page without opening it. */
@Injectable({ providedIn: 'root' })
export class VersioningRequestsService {

    constructor(private http: HttpClient, private versioning: BucketVersioningStore) {
    }

    /** The signed-in owner's open requests, newest first. */
    open(): Observable<OpenVersioningRequest[]> {
        return this.http.get<OpenVersioningRequest[]>(`${backendBase()}/api/assistant/versioning-requests`);
    }

    dismiss(id: string): Observable<void> {
        return this.http.post<void>(`${backendBase()}/api/assistant/versioning-requests/${encodeURIComponent(id)}/dismiss`, {});
    }

    /** Suspending: new saves and deletes replace files and keep no copy; versions kept so far stay. */
    suspend(connectionId: string, bucket: string): Observable<BucketVersioningChange> {
        return this.http.post<BucketVersioningChange>(versioningUrl(connectionId), { enabled: false },
            { params: new HttpParams().set('bucket', bucket) })
            .pipe(tap(() => this.versioning.forget({ connectionId, rootId: bucket })));
    }

    /** Answers every open request for the bucket; old versions are removed after the days given. */
    turnOn(connectionId: string, bucket: string, expireOldVersionsAfterDays: number): Observable<BucketVersioningChange> {
        const body = { enabled: true, expireOldVersionsAfterDays: clampOldVersionDays(expireOldVersionsAfterDays) };
        return this.http.post<BucketVersioningChange>(versioningUrl(connectionId), body, { params: new HttpParams().set('bucket', bucket) })
            .pipe(tap(() => this.versioning.forget({ connectionId, rootId: bucket })));
    }
}
