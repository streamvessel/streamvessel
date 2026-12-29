import { Injectable } from '@angular/core';
import { S3BackendConnectionService } from "../connectors/s3/backend/s3-backend-connection.service";
import { S3LocalConnectionService } from "../connectors/s3/extension/s3-local-connection.service";
import { ConnectionTestAttempt, CreateConnectionResult, S3ConnectionService } from "./s3-connection.service";
import { catchError, forkJoin, from, map, Observable, of, switchMap, take, tap, throwError } from 'rxjs';
import { ConnectionTypeEnum, S3Connection } from './dto/S3Connection';
import { Connection } from './dto/connection';

// For `RoutingService`, which reaches this module only through `import()`.
export { userConnections } from './dto/connection';
import { AuthService } from "../../../service/auth.service";
import { AnalyticsService } from '../../../service/analytics.service';
import { parseBucketPath, ProviderId } from '@stream-vessel/s3-endpoint-kit';
import { S3StateService } from './s3-state.service';
import { BucketRegionCacheService } from '../connectors/s3/extension/bucket-region-cache.service';
import { ConnectorId } from '../connectors/connector-id';
import { TestConnectionResult } from './dto/TestConnectionResult';
import { CorsOutcome } from './dto/CorsOutcome';
import { testFailureCode } from '../common/test-failure-code';
import { connectionTestDimensions } from '../common/connection-test-dimensions';
import { usesAssumeRole } from '../common/assume-role';
import { ConnectionTypeResolver } from './connection-type-resolver';
import { localOnlyClient } from '../../../service/target';
import { CreateBucketRequest, CreatedBucket } from './dto/CreatedBucket';
import { FeaturesService } from '../../../service/features.service';
import { diskEnabled, thisPcConnection } from '../connectors/disk/disk-enabled';
import { LocalDisk } from '../../../service/runtime/local-disk';
import { THIS_PC_ID } from '../connectors/disk/disk-ids';

/** A listing, and whether the account half of it is missing rather than empty. */
export interface ConnectionListing {
    connections: Connection[];
    accountFailed: boolean;
    /** A packaged app whose account is not ready (signed out, terms pending, unavailable): its
     *  connections were never asked for, so their absence here says nothing about them. */
    accountNotAsked?: boolean;
}

@Injectable({
    providedIn: 'root'
})
export class DynamicS3ConnectionService implements S3ConnectionService {

    constructor(
        private backendConnectionService: S3BackendConnectionService,
        private localConnectionService: S3LocalConnectionService,
        private authService: AuthService,
        private analyticsService: AnalyticsService,
        private stateService: S3StateService,
        private bucketRegionCache: BucketRegionCacheService,
        private types: ConnectionTypeResolver,
        private features: FeaturesService,
        private disk: LocalDisk) {
    }

    getConnections(includeShared = false): Observable<Connection[]> {
        return this.listConnections(includeShared).pipe(map(listing => listing.connections));
    }

    listConnections(includeShared = false): Observable<ConnectionListing> {
        if (!localOnlyClient()) {
            return this.backendConnectionService.getConnections(includeShared).pipe(
                map(connections => ({ connections, accountFailed: false })),
            );
        }
        const account$: Observable<ConnectionListing> = this.authService.accountReady$.pipe(
            take(1),
            switchMap(ready => ready
                ? this.backendConnectionService.getConnections(includeShared).pipe(
                    map(connections => ({ connections, accountFailed: false })))
                : of({ connections: [], accountFailed: false, accountNotAsked: true })),
            catchError(err => {
                console.warn('Account connections unavailable, listing this device only', err);
                return of({ connections: [], accountFailed: true });
            }),
        );
        // This PC last: it is no connection the user made, and the list is theirs first.
        const builtIn = diskEnabled(this.features, this.disk) ? [thisPcConnection()] : [];
        return forkJoin([this.localConnectionService.getConnections(), account$]).pipe(
            map(([device, account]) => ({
                ...account, connections: [...device, ...account.connections, ...builtIn],
            })),
        );
    }

    getConnection(connectionId: string): Observable<S3Connection> {
        return this.handleConnection(
            connectionId,
            () => this.backendConnectionService.getConnection(connectionId),
            () => this.localConnectionService.getConnection(connectionId)
        )
    }

    /** A connection saved on this device, whichever connector owns it. getConnection answers for S3 alone. */
    getDeviceConnection(connectionId: string): Observable<Connection | undefined> {
        return this.localConnectionService.getConnections().pipe(
            map(connections => connections.find(c => c.connectionId === connectionId)));
    }

    createConnection(s3Connection: S3Connection, provider?: ProviderId): Observable<CreateConnectionResult> {
        let result$: Observable<CreateConnectionResult>;
        switch (s3Connection.type) {
            case ConnectionTypeEnum.local:
                result$ = this.localConnectionService.createConnection(s3Connection);
                break;
            case ConnectionTypeEnum.cloud:
                result$ = this.backendConnectionService.createConnection(s3Connection);
                break;
            default:
                result$ = this.backendConnectionService.createConnection(s3Connection);
        }
        return result$.pipe(tap(() => this.analyticsService.trackConnectionCreate(
            s3Connection.type, provider, !!s3Connection.bucketPath, usesAssumeRole(s3Connection))));
    }

    updateConnection(s3Connection: S3Connection): Observable<CorsOutcome[]> {
        let result$: Observable<CorsOutcome[]>;
        switch (s3Connection.type) {
            case ConnectionTypeEnum.local:
                result$ = this.localConnectionService.updateConnection(s3Connection);
                break;
            case ConnectionTypeEnum.cloud:
                result$ = this.backendConnectionService.updateConnection(s3Connection);
                break;
            default:
                result$ = this.backendConnectionService.updateConnection(s3Connection);
        }
        return result$.pipe(
            tap(() => this.analyticsService.trackConnectionUpdate(
                s3Connection.type, !!s3Connection.bucketPath, usesAssumeRole(s3Connection))),
            // Cached hints outrank connection.region, so an edit must evict them — and must not
            // report success first: get() re-reads storage on a memo miss, so a browse starting
            // inside that window would re-memoise the hint being discarded. clearConnection
            // swallows its own errors, so chaining it can never fail the save.
            switchMap(outcomes => from(this.bucketRegionCache.clearConnection(s3Connection.connectionId))
                .pipe(map(() => outcomes))),
        );
    }

    testConnection(s3Connection: S3Connection, newSecretKey = false,
                   attempt?: ConnectionTestAttempt): Observable<TestConnectionResult> {
        let result$: Observable<TestConnectionResult>;
        switch (s3Connection.type) {
            case ConnectionTypeEnum.local:
                result$ = this.localConnectionService.testConnection(s3Connection, newSecretKey);
                break;
            case ConnectionTypeEnum.cloud:
                result$ = this.backendConnectionService.testConnection(s3Connection, newSecretKey);
                break;
            default:
                result$ = this.backendConnectionService.testConnection(s3Connection);
        }
        const dimensions = connectionTestDimensions(s3Connection, !!attempt?.auto);
        return result$.pipe(tap({
            next: () => this.analyticsService.trackConnectionTestSucceeded(
                s3Connection.type, attempt?.provider, attempt?.context, dimensions),
            error: (err) => this.analyticsService.trackConnectionTestFailed(
                s3Connection.type, testFailureCode(err), attempt?.provider, attempt?.context, dimensions)
        }));
    }

    /** `partOfMove` for the device copy a promotion removes: the user did not delete anything,
     *  and counting it as one makes every move read as an abandoned connection. `connector` is
     *  the record's, which only the caller holds: every connector's records are deleted here. */
    deleteConnection(connectionId: string,
                     { partOfMove = false, connector }: { partOfMove?: boolean; connector?: ConnectorId } = {},
    ): Observable<string> {
        if (connectionId === THIS_PC_ID) {
            return throwError(() => new Error('This PC is built in and cannot be deleted.'));
        }
        return this.types.typeOf(connectionId).pipe(
            switchMap(connectionType => {
                const deleted$ = connectionType === ConnectionTypeEnum.local
                    ? this.localConnectionService.deleteConnection(connectionId)
                    : this.backendConnectionService.deleteConnection(connectionId);
                return deleted$.pipe(tap(() => {
                    if (!partOfMove) {
                        this.analyticsService.trackConnectionDelete(connectionType, connector);
                    }
                    this.forgetConnectionState(connectionId);
                }));
            }),
        );
    }

    /** Drops everything this device keeps about a connection that is gone: deleted here, or
     *  found missing from a listing because it was deleted or unshared elsewhere. */
    forgetConnectionState(connectionId: string): void {
        void this.stateService.clearConnectionState(connectionId);
        // Fire-and-forget, unlike updateConnection: the id is retired and new connections get a
        // fresh UUID, so a hint outliving the removal is orphaned data, never a wrong signature.
        void this.bucketRegionCache.clearConnection(connectionId);
    }

    getBuckets(connectionId: string): Observable<string[]> {
        return this.getConnection(connectionId).pipe(
            switchMap(connection => {
                const { bucket } = parseBucketPath(connection.bucketPath);
                if (bucket) return of([bucket]);
                return this.handleConnection(
                    connectionId,
                    () => this.backendConnectionService.getBuckets(connectionId),
                    () => this.localConnectionService.getBuckets(connectionId)
                );
            })
        );
    }

    // Each side refuses a scoped connection itself: the backend with 403, the device once it
    // has read the record it needs anyway, so neither pays a lookup first.
    createBucket(connectionId: string, request: CreateBucketRequest): Observable<CreatedBucket> {
        return this.types.typeOf(connectionId).pipe(
            switchMap(type => (type === ConnectionTypeEnum.local
                ? this.localConnectionService.createBucket(connectionId, request)
                : this.backendConnectionService.createBucket(connectionId, request)
            ).pipe(tap(() => this.analyticsService.trackCreateBucket(type)))),
        );
    }

    setCorsForAllBuckets(connectionId: string): Observable<CorsOutcome[]> {
        return this.handleConnection<CorsOutcome[]>(
            connectionId,
            () => this.backendConnectionService.setCorsForAllBuckets(connectionId),
            () => this.localConnectionService.setCorsForAllBuckets(connectionId)
        ).pipe(tap(outcomes => this.analyticsService.trackCorsApply(
            Array.isArray(outcomes) ? outcomes.filter(o => o?.status === 'FAILED').length : 0
        )));
    }

    private handleConnection<T>(
        connectionId: string,
        backendConnectionServiceMethod: () => Observable<T>,
        localConnectionServiceMethod: () => Observable<T>,
    ): Observable<T> {
        return this.types.typeOf(connectionId).pipe(
            switchMap(type => type === ConnectionTypeEnum.local
                ? localConnectionServiceMethod()
                : backendConnectionServiceMethod()),
        );
    }
}
