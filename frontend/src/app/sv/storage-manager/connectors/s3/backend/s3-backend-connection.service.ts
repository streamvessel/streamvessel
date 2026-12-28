import { inject, Injectable } from '@angular/core';
import { ServerFeatures } from '../../../../../service/server-config/server-features.service';
import { Observable } from "rxjs";
import { AbstractApiService } from "../../../../common/service/abstract-api-service";
import { ConnectionTypeEnum, S3Connection } from "../../../service/dto/S3Connection";
import { CreateConnectionResult, S3ConnectionService } from "../../../service/s3-connection.service";
import { map } from "rxjs/operators";
import { TestConnectionResult } from "../../../service/dto/TestConnectionResult";
import { CorsOutcome } from "../../../service/dto/CorsOutcome";
import { HANDLES_UNAUTHORIZED, noRetry } from "../../../../../interceptors/http-context-tokens";
import { ConnectionCreatedUnreportedError, CreatedConnection } from "../../../service/dto/CreatedConnection";
import { CreateBucketRequest, CreatedBucket } from '../../../service/dto/CreatedBucket';
import { FederatedConnection } from '../../../service/dto/FederatedConnection';

@Injectable({
    providedIn: 'root'
})
export class S3BackendConnectionService extends AbstractApiService implements S3ConnectionService {

    API_ROUTE: string = "/s3/connections";

    private readonly server = inject(ServerFeatures);

    getConnections(includeShared = false): Observable<S3Connection[]> {
        // Opt-in per caller: routing and the welcome guard ask "does this user
        // have connections of their own yet", and shared rows would answer a different question.
        const options = includeShared && this.server.shown('receiveShares') ? { params: { include: 'shared' } } : {};
        return this.http.get<S3Connection[]>(this.getApiRoute(), options).pipe(
            map(connections =>
                connections.map(connection => {
                    connection.type = ConnectionTypeEnum.cloud;
                    return connection;
                })
            )
        );
    }

    /**
     * A provider's dedicated install: the connection that opens `bucket` for the user who signed in
     * through the provider (the server's `POST /api/s3/connections/federated/resolve`). The provider is asked
     * about `prefix` (no leading slash; empty for the bucket's root, which is then not sent), so a user
     * who may list only their own folder of a shared bucket is let in. Its refusals are told apart by
     * `errorCode` (`openLinkFailure`). Not retried: a 503 here means the keys could not be had, and
     * asking again at once gets the same answer. A 401 is the caller's to answer (`HANDLES_UNAUTHORIZED`).
     */
    resolveFederated(bucket: string, prefix = ''): Observable<FederatedConnection> {
        const body = prefix ? { bucket, prefix } : { bucket };
        const context = noRetry().context.set(HANDLES_UNAUTHORIZED, true);
        return this.http.post<FederatedConnection>(this.getApiRoute() + '/federated/resolve', body, { context });
    }

    getConnection(connectionId: string): Observable<S3Connection> {
        return this.http.get<S3Connection>(this.getApiRoute() + `/${connectionId}`).pipe(
            map(connection => {
                connection.type = ConnectionTypeEnum.cloud;
                return connection;
            })
        );
    }

    createAndReturn(s3Connection: S3Connection): Observable<CreatedConnection> {
        return this.http.post<CreatedConnection | CorsOutcome[]>(this.getApiRoute(), s3Connection, noRetry()).pipe(
            // An older backend answers the bare outcome array, with no created connection to report.
            map(response => {
                const created = Array.isArray(response) ? null : response?.connection;
                if (!created?.connectionId) {
                    throw new ConnectionCreatedUnreportedError();
                }
                return {
                    connection: { ...created, type: ConnectionTypeEnum.cloud },
                    corsOutcomes: Array.isArray(response) ? response : response.corsOutcomes ?? [],
                };
            })
        );
    }

    createConnection(s3Connection: S3Connection): Observable<CreateConnectionResult> {
        return this.http.post<CreatedConnection | CorsOutcome[]>(this.getApiRoute(), s3Connection, noRetry()).pipe(
            // An older backend answers the bare outcome array, with no connection
            // to report — unlike createAndReturn, that is not an error here: connectionId is
            // simply left undefined and the save still succeeded.
            map(response => Array.isArray(response)
                ? { corsOutcomes: response, connectionId: undefined }
                : { corsOutcomes: response?.corsOutcomes ?? [], connectionId: response?.connection?.connectionId })
        );
    }

    updateConnection(s3Connection: S3Connection): Observable<CorsOutcome[]> {
        return this.http.put<CorsOutcome[]>(this.getApiRoute() + `/${s3Connection.connectionId}`, s3Connection);
    }

    testConnection(s3Connection: S3Connection, newSecretKey = false): Observable<TestConnectionResult> {
        return this.http.post<TestConnectionResult>(this.getApiRoute() + `?checkConnection=true`, {
            ...s3Connection,
            newSecretKey
        });
    }

    deleteConnection(connectionId: string): Observable<string> {
        return this.http.delete<void>(this.getApiRoute() + `/${connectionId}`).pipe(map(_ => connectionId))
    }

    getBuckets(connectionId: string): Observable<string[]> {
        return this.http.get<string[]>(this.getApiRoute() + `/${connectionId}/buckets`)
    }

    // noRetry: a create the provider took but whose answer was lost would retry into
    // BucketAlreadyOwnedByYou and report a success as a failure.
    createBucket(connectionId: string, request: CreateBucketRequest): Observable<CreatedBucket> {
        const body: CreateBucketRequest = request.region ? { name: request.name, region: request.region } : { name: request.name };
        return this.http.post<CreatedBucket>(this.getApiRoute() + `/${connectionId}/buckets`, body, noRetry());
    }

    setCorsForAllBuckets(connectionId: string): Observable<CorsOutcome[]> {
        return this.http.post<CorsOutcome[]>(this.getApiRoute() + `/${connectionId}/cors`, "");
    }

    /** One bucket's CORS rule for this app. Owner only. */
    getBucketCors(connectionId: string, bucket: string): Observable<CorsOutcome> {
        return this.http.get<CorsOutcome>(this.getApiRoute() + `/${connectionId}/cors`, { params: { bucket } });
    }

    /** Adds the app's rule to one bucket, keeping its other rules. Not retried: a refusal repeats. */
    setBucketCors(connectionId: string, bucket: string): Observable<CorsOutcome> {
        return this.http.post<CorsOutcome>(this.getApiRoute() + `/${connectionId}/cors`, null, { params: { bucket }, ...noRetry() });
    }
}
