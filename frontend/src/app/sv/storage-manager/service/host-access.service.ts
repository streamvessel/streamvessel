import { Injectable } from '@angular/core';
import { Observable, defer, from, throwError } from 'rxjs';
import { catchError, switchMap } from 'rxjs/operators';
import { HostPermissions } from '../../../service/runtime/host-permissions';
import { connectionToOrigins, endpointHostLabel, originsFreedByEdit, originsUnclaimed, revocableOrigins }
    from '../common/connection-origins';
import { AzureBlobConnection, Connection, isAzureBlobConnection } from './dto/connection';
import { azureGrantReason, azureHost, azureOrigins } from '../connectors/azure/azure-endpoint';
import { isConnectivityError } from '../common/connectivity-error';
import { ConnectionTypeEnum, S3Connection } from './dto/S3Connection';
import { backendHostLabel, backendOriginPattern } from '../../../service/backend-url';
import { S3LocalConnectionService } from '../connectors/s3/extension/s3-local-connection.service';
import { PackagedOriginAccessService } from '../../../service/packaged-origin-access.service';
import { HostGrantDeniedError } from '../../../service/client-token';
import { chromeExtension } from '../../../service/target';

// providedIn:'root' so it resolves from the PrimeNG dynamic-dialog injector,
// which sees the root injector but NOT the lazy SvModule. The HostGrantPrompter
// behind PackagedOriginAccessService is therefore bound at AppModule (root)
// level too — binding it in SvModule compiles and then throws
// NullInjectorError at runtime.
const ACCOUNT_GRANT_REASON = 'Stream Vessel needs access to its own backend to reach your account connections.';

@Injectable({ providedIn: 'root' })
export class HostAccessService {
    constructor(
        private hostPermissions: HostPermissions,
        private originAccess: PackagedOriginAccessService,
        private s3LocalConnectionService: S3LocalConnectionService,
    ) {}

    /** True if the connection's hosts are already granted (no prompt). */
    async isGranted(connection: S3Connection | AzureBlobConnection): Promise<boolean> {
        if (!chromeExtension()) return true;
        return this.hostPermissions.contains(grantTarget(connection).origins);
    }

    /**
     * Ensure host access for a connection, prompting (with priming) if needed.
     * Must ultimately be reachable from a user gesture so the dialog's Allow
     * click can back chrome.permissions.request().
     */
    async ensureFor(connection: S3Connection | AzureBlobConnection): Promise<boolean> {
        if (!chromeExtension()) return true;
        const { label, origins, reason } = grantTarget(connection);
        return this.ensureOrigins(label, origins, reason);
    }

    /**
     * Origin-level counterpart to isGranted: answers without prompting.
     *
     * The pair exists because a listing that nobody asked for — a workspace restore at
     * page load — must not open a modal, and chrome.permissions.request needs a gesture it
     * does not have there anyway. The caller surfaces the inline affordance instead.
     */
    async originsGranted(origins: string[]): Promise<boolean> {
        if (!chromeExtension()) return true;
        return this.hostPermissions.contains(origins);
    }

    /**
     * Give back the host access a deleted connection was the last user of.
     *
     * Nothing did this before, so every server a user ever connected to stayed granted
     * after they disconnected it, and the granted list only grew. The arithmetic matters
     * more than the call: revoking everything the deleted connection used would break a
     * sibling pointed at the same server, which is an ordinary setup — one Nextcloud host
     * carrying a personal and a shared connection.
     *
     * Deliberately not awaited by the delete flow and deliberately never throwing. The
     * connection is already gone by the time this runs; a grant that outlives it is untidy
     * rather than harmful, and it is repaired the next time the same host is deleted. A
     * deletion must not report failure because Chrome declined to tidy up.
     */
    async release(deleted: Connection, remaining: Connection[]): Promise<void> {
        if (!chromeExtension()) return;
        await this.give(revocableOrigins(deleted, remaining));
    }

    /** Never throws: see release(). */
    private async give(origins: string[]): Promise<void> {
        if (!origins.length) return;
        try {
            await this.hostPermissions.remove(origins);
        } catch {
            // Chrome refuses to remove an origin backed by a required permission, and
            // answers a malformed pattern the same way. Neither is the user's problem.
        }
    }

    /**
     * Give back the host an edit stopped needing.
     *
     * `test()` grants the NEW host before anything is saved, and nothing gave the old one
     * back — so repairing an address that moved left permanent access to a server no
     * connection names any more, invisible in the app and removable only from
     * chrome://extensions. Same defect release() exists for, on the one path that changes
     * a host rather than removing one.
     *
     * `before` is the record as it was; `connections` is the list as it stands now, with
     * the edited connection in it under its new address. An edit that changed only the
     * display name therefore frees nothing.
     */
    async releaseAfterEdit(before: Connection, connections: Connection[]): Promise<void> {
        if (!chromeExtension()) return;
        await this.give(originsFreedByEdit(before, connections));
    }

    /**
     * Give back what a connection dialog granted and then did not save: Test asks for the
     * host before anything is written, so Cancel otherwise left it granted. `connections`
     * is the list as it stands, and anything in it still using a granted origin keeps it.
     */
    async releaseUnsaved(granted: string[], connections: Connection[]): Promise<void> {
        if (!chromeExtension()) return;
        await this.give(originsUnclaimed(granted, connections));
    }

    /**
     * Origin-level entry point. Delegates so this and PackagedOriginAccessService
     * share one in-flight map — two callers racing for the same origins must not
     * open two native prompts.
     */
    async ensureOrigins(label: string, origins: string[], reason?: string): Promise<boolean> {
        return this.originAccess.ensureOrigins(label, origins, reason);
    }

    /**
     * Wrap an S3/STS operation so a missing-grant failure becomes the priming
     * dialog + automatic retry, instead of a generic "Can't connect to host".
     * Genuine failures — and the web build — pass straight through unchanged.
     *
     * `op` MUST be a factory (not a live Observable) because the AWS SDK calls
     * are promise-wrapped (`from(s3Client.send(...))`); resubscribing to a
     * pre-built `from(promise)` would NOT re-issue the request. `defer(op)`
     * re-invokes the factory on each (re)subscribe.
     *
     * KNOWN LIMITATION: that retry restarts the factory FROM THE BEGINNING, so a
     * multi-emission source (`listFilesWithCommonPrefixPaged`) failing at page k
     * re-emits pages 1..k on the same subscription. No caller handles that today:
     * search would double-count its results, and a folder MOVE would re-copy from
     * sources it already deleted. Reachable only when the grant is revoked
     * mid-drain — if page 1 succeeded, the grant existed — which is why this is
     * recorded rather than fixed.
     */
    recoverMissingGrant<T>(connection: S3Connection, op: () => Observable<T>): Observable<T> {
        return defer(op).pipe(
            catchError(err => {
                // Pre-filter to connectivity-shaped errors so AccessDenied,
                // NoSuchBucket, SignatureDoesNotMatch etc. never trigger an
                // async permission check.
                if (!isConnectivityError(err)) return throwError(() => err);
                return from(this.isGranted(connection)).pipe(
                    switchMap(granted => granted
                        ? throwError(() => err)                                  // genuine connectivity → existing behavior
                        // Not the original error: a decline is not a connection failure, and
                        // reading it as one makes the retry re-open the dialog just dismissed.
                        : from(this.ensureFor(connection)).pipe(                 // prime + native request (dedup'd internally)
                            switchMap(ok => ok
                                ? defer(op)
                                : throwError(() => new HostGrantDeniedError(grantTarget(connection).label))))),
                );
            }),
        );
    }

    /**
     * Convenience for callers that have a connectionId but not the resolved
     * S3Connection. Resolves the connection, then delegates to
     * recoverMissingGrant. Use this at sites that bypass DynamicS3Service.
     */
    recoverByConnectionId<T>(connectionId: string, op: () => Observable<T>): Observable<T> {
        return this.s3LocalConnectionService.getConnection(connectionId).pipe(
            switchMap(connection => connection
                ? this.recoverMissingGrant(connection, op)
                : throwError(() => new Error(`Connection not found: ${connectionId}`))),
        );
    }
}

function grantTarget(connection: S3Connection | AzureBlobConnection): { label: string, origins: string[], reason?: string } {
    return connection.type === ConnectionTypeEnum.cloud
        ? { label: backendHostLabel(), origins: [backendOriginPattern()], reason: ACCOUNT_GRANT_REASON }
        : isAzureBlobConnection(connection)
            ? { label: azureHost(connection.endpoint), origins: azureOrigins(connection.endpoint),
                reason: azureGrantReason(connection.endpoint) }
            : { label: endpointHostLabel(connection.serviceEndpoint), origins: connectionToOrigins(connection) };
}
