import { Injectable } from '@angular/core';
import { catchError, from, map, Observable, switchMap, tap, throwError } from 'rxjs';
import { AnalyticsService } from '../../../service/analytics.service';
import { backendHostLabel, backendOriginPattern } from '../../../service/backend-url';
import { PackagedOriginAccessService } from '../../../service/packaged-origin-access.service';
import { S3BackendConnectionService } from '../connectors/s3/backend/s3-backend-connection.service';
import { ExplorerPanesService } from './explorer-panes.service';
import { DynamicS3ConnectionService } from './dynamic-s3-connection.service';
import { S3StateService } from './s3-state.service';
import { unsupportedForAccount } from './dto/account-capacity';
import { S3Connection } from './dto/S3Connection';
import { ConnectionCreatedUnreportedError, CreatedConnection } from './dto/CreatedConnection';

const ACCOUNT_GRANT_REASON =
    'Stream Vessel needs access to its own backend to move this connection into your account.';

/** The account copy was created; what came after it was not done. `created` names that copy
 *  when the server reported it, so a caller can carry on with it. */
export class AccountCopyLeftBehindError extends Error {
    constructor(public readonly reason: unknown, public readonly created?: S3Connection) {
        super('The connection was created in the account but this device still has its own copy');
        this.name = 'AccountCopyLeftBehind';
    }
}

/** The server could not reach the storage the device connection points at. */
export class UnreachableFromAccountError extends Error {
    constructor(public readonly reason: unknown) {
        super('Stream Vessel could not reach this storage from its own servers');
        this.name = 'UnreachableFromAccount';
    }
}

export class UnsupportedForAccountError extends Error {
    constructor(public readonly fields: string[]) {
        super(`The account cannot hold ${fields.join(', ')}`);
        this.name = 'UnsupportedForAccount';
    }
}

// Provided by SvModule, not at the root: it injects the panes service, which only the lazy module has.
@Injectable()
export class PromoteConnectionService {

    constructor(
        private backend: S3BackendConnectionService,
        private connections: DynamicS3ConnectionService,
        private state: S3StateService,
        private panes: ExplorerPanesService,
        private originAccess: PackagedOriginAccessService,
        private analytics: AnalyticsService,
    ) {
    }

    promote(connection: S3Connection): Observable<CreatedConnection> {
        const unsupported = unsupportedForAccount(connection);
        if (unsupported.length > 0) {
            return throwError(() => new UnsupportedForAccountError(unsupported));
        }
        const oldId = connection.connectionId;
        const forAccount = { ...connection, connectionId: null, corsAllowed: true };

        return from(this.originAccess.ensureOrigins(
            backendHostLabel(), [backendOriginPattern()], ACCOUNT_GRANT_REASON)).pipe(
            switchMap(granted => granted
                // Working on this device says nothing about the server reaching it: a device
                // connection may name an address only this computer can resolve.
                ? this.backend.testConnection(forAccount, true).pipe(
                    catchError(err => throwError(() => new UnreachableFromAccountError(err))),
                    switchMap(() => this.backend.createAndReturn(forAccount)))
                : throwError(() => new Error('Access to the Stream Vessel backend was not granted'))),
            // The connection exists even when the answer could not name it, so moving again would
            // make a second one.
            catchError(err => throwError(() => err instanceof ConnectionCreatedUnreportedError
                ? new AccountCopyLeftBehindError(err) : err)),
            // Deleting the device record is what clears its saved state, so copy that state first.
            switchMap(created => from(this.state.copyConnectionState(oldId, created.connection.connectionId)).pipe(
                tap(() => this.panes.rewriteConnectionId(oldId, created.connection.connectionId)),
                switchMap(() => this.connections.deleteConnection(oldId, { partOfMove: true })),
                tap(() => this.analytics.trackConnectionPromote()),
                map(() => created),
                catchError(err => throwError(() => new AccountCopyLeftBehindError(err, created.connection))),
            )),
        );
    }
}
