import { Injectable } from '@angular/core';
import { from, Observable, of, switchMap, throwError } from 'rxjs';
import { HostGrantDeniedError } from './client-token';
import { HostPermissions } from './runtime/host-permissions';
import { HostGrantPrompter } from '../sv/storage-manager/service/host-grant-prompter';
import { endpointHostLabel, presignedUrlToOrigins } from '../sv/storage-manager/common/connection-origins';
import { packagedApp } from './target';

const TRANSFER_GRANT_REASON =
    'Stream Vessel needs access to this storage host to transfer the file. '
    + 'Listing and browsing already work without it.';

/**
 * Emits `value` if the host is granted, or fails with the refusal. The prompt fires when the
 * promise is created, not on subscribe — every caller builds it inside a switchMap.
 */
export function whenGranted<T>(host: string, grant: Promise<boolean>, value: T): Observable<T> {
    return from(grant).pipe(
        switchMap(granted => granted
            ? of(value)
            : throwError(() => new HostGrantDeniedError(host))),
    );
}

/** The host a transfer URL points at, as the priming dialog names it. */
export function transferHostLabel(url: string): string {
    try {
        return endpointHostLabel(new URL(url).hostname);
    } catch {
        return url;
    }
}

/**
 * Host grants for origin sets that are not a storage connection.
 *
 * Split out of HostAccessService so eager `app/service/` consumers can ask for a
 * grant without importing that class, which reaches the AWS SDK through
 * S3LocalConnectionService and would pull both SDK clients into the initial
 * bundle. HostAccessService delegates here so both share one in-flight map.
 *
 * The HostGrantPrompter import points into the lazy sv/ tree, inverting the
 * usual layer direction. It costs nothing — the file is a dependency-free
 * abstract class, and AppModule already binds it at root — but a concrete must
 * never be imported here.
 */
@Injectable({ providedIn: 'root' })
export class PackagedOriginAccessService {

    /**
     * In-flight `prompt(...)` promises keyed by the joined origin set, so two
     * callers racing cannot open two native prompts. Cleared on settle, so a
     * denied dialog does not suppress future prompts.
     */
    private readonly inFlight = new Map<string, Promise<boolean>>();

    constructor(
        private hostPermissions: HostPermissions,
        private prompter: HostGrantPrompter,
    ) {
    }

    /** Grant the host a backend-minted transfer URL points at. */
    async ensureForTransferUrl(url: string): Promise<boolean> {
        const origins = presignedUrlToOrigins(url);
        if (origins.length === 0) return true;
        return this.ensureOrigins(endpointHostLabel(new URL(url).hostname), origins, TRANSFER_GRANT_REASON);
    }

    /** True if already granted. Never prompts. */
    async contains(origins: string[]): Promise<boolean> {
        if (!packagedApp()) return true;
        return this.hostPermissions.contains(origins);
    }

    /**
     * Ensure the origins are granted, prompting (with priming) if needed. Must be
     * reachable from a user gesture so the dialog's Allow click can back
     * chrome.permissions.request().
     */
    async ensureOrigins(label: string, origins: string[], reason?: string): Promise<boolean> {
        if (!packagedApp()) return true;
        if (await this.hostPermissions.contains(origins)) return true;
        const key = origins.join(' ');
        const existing = this.inFlight.get(key);
        if (existing !== undefined) return existing;
        const pending = this.prompter.prompt(label, origins, reason).finally(() => this.inFlight.delete(key));
        this.inFlight.set(key, pending);
        return pending;
    }
}
