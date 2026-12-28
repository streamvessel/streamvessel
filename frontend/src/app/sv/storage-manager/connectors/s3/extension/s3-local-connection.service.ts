import { Injectable } from '@angular/core';
import { CreateConnectionResult, S3ConnectionService } from "../../../service/s3-connection.service";
import { Observable, of, from, throwError } from 'rxjs';
import { S3Connection } from '../../../service/dto/S3Connection';
import { Connection, isS3Connection } from '../../../service/dto/connection';
import { CredentialsStorageService } from "../../../service/credentials-storage.service";
import { catchError, map, switchMap } from "rxjs/operators";
import { S3LocalService, envelopeFromError } from "./s3-local.service";
import { StsService } from "./sts.service";
import { TestConnectionResult } from "../../../service/dto/TestConnectionResult";
import {
    inferProviderFromEndpoint,
    inspectTestResponseForBucketScope,
    parseBucketPath,
    TestResponseEnvelope,
} from '@stream-vessel/s3-endpoint-kit';
import { CorsOutcome } from "../../../service/dto/CorsOutcome";
import { CreateBucketRequest, CreatedBucket, ScopedConnectionCreateError } from "../../../service/dto/CreatedBucket";
import { usesAssumeRole } from '../../../common/assume-role';

@Injectable({
    providedIn: 'root'
})
export class S3LocalConnectionService implements S3ConnectionService {

    constructor(
        private storageService: CredentialsStorageService,
        private s3LocalService: S3LocalService,
        private stsService: StsService
    ) {
    }

    getConnections(): Observable<Connection[]> {
        return from(this.storageService.getAll()).pipe(map(connections => connections.map(
            connection => isS3Connection(connection) ? this.newConnection(connection) : connection,
        )));
    }

    /** Whichever connector owns it; getConnection answers for S3 alone. */
    holdsConnection(connectionId: string): Observable<boolean> {
        return from(this.storageService.get(connectionId)).pipe(map(connection => !!connection));
    }

    getConnection(connectionId: string): Observable<S3Connection> {
        return from(this.storageService.getS3(connectionId)).pipe(
            map(connection => this.newConnection(connection))
        );
    }

    async getConnectionNonObservable(connectionId: string): Promise<S3Connection> {
        const connection = await this.storageService.getS3(connectionId);
        return this.newConnection(connection);
    }

    createConnection(connection: S3Connection): Observable<CreateConnectionResult> {
        const toSave = this.newConnection(connection);
        toSave.connectionId = crypto.randomUUID();
        return from(this.storageService.put(toSave.connectionId, toSave)).pipe(
            map(() => ({ corsOutcomes: [], connectionId: toSave.connectionId }))
        );
    }

    updateConnection(connection: S3Connection): Observable<CorsOutcome[]> {
        const toSave = this.newConnection(connection);
        return from(this.storageService.put(toSave.connectionId, toSave)).pipe(
            map(() => [])
        );
    }

    testConnection(connection: S3Connection, newSecretKey = false): Observable<TestConnectionResult> {
        const { bucket, prefix } = parseBucketPath(connection.bucketPath);
        // The endpoint is the source of truth for the provider: the connection form strips
        // `provider` from the test payload, and saved connections never persist it. A bare 'aws'
        // default would make scope detection compare a DO/R2/B2/Wasabi host against the
        // amazonaws.com suffix and always come up empty.
        const provider = inferProviderFromEndpoint(connection.serviceEndpoint);
        const detectScope = (envelope: TestResponseEnvelope) =>
            inspectTestResponseForBucketScope(envelope, connection.serviceEndpoint ?? '', provider);

        const attachScope = (result: TestConnectionResult, envelope: TestResponseEnvelope): TestConnectionResult => {
            const scope = detectScope(envelope);
            return scope ? { ...result, endpointBucketScope: scope } : result;
        };

        // Errors bypass map(), so the failure path needs its own hook: annotate the error with
        // the detection and rethrow, letting the component surface the fix alongside the error.
        // Mutating rather than rebuilding keeps the error's identity for handleError's name switch.
        const attachScopeToError = (err: any) => {
            const scope = detectScope(envelopeFromError(err));
            if (scope) {
                err.endpointBucketScope = scope;
            }
            throw err;
        };

        const runTest = (resolved: S3Connection, sessionToken?: string): Observable<TestConnectionResult> => {
            if (bucket) {
                return this.s3LocalService.probeScopedConnection(resolved, bucket, prefix, sessionToken).pipe(
                    map(({ result, envelope }) => attachScope(result, envelope)),
                );
            }
            return this.s3LocalService.getBucketsOfConnection(resolved, sessionToken).pipe(
                map(({ buckets, headers, region }) => attachScope(
                    { mode: 'unscoped' as const, buckets: buckets.map(b => ({ name: b })), region },
                    { headers },
                )),
            );
        };

        if (usesAssumeRole(connection)) {
            return from(this.stsService.getCredentials(connection)).pipe(
                catchError(err => {
                    err.phase = 'assume-role';
                    throw err;
                }),
                switchMap(tempCreds => runTest({
                    ...connection,
                    accessKey: tempCreds.accessKeyId,
                    secretKey: tempCreds.secretAccessKey,
                }, tempCreds.sessionToken)),
                catchError(attachScopeToError),
            );
        }

        return runTest(connection).pipe(catchError(attachScopeToError));
    }

    deleteConnection(connectionId: string): Observable<string> {
        return from(this.storageService.remove(connectionId))
            .pipe(map(_ => connectionId));
    }

    getBuckets(connectionId: string): Observable<string[]> {
        return from(this.getConnectionNonObservable(connectionId)).pipe(
            switchMap(connection => {
                const { bucket } = parseBucketPath(connection.bucketPath);
                if (bucket) return of([bucket]);
                return this.s3LocalService.getBucketsOfConnection(connection).pipe(
                    map(({ buckets }) => buckets),
                );
            })
        );
    }

    // A device reaches the new bucket without CORS, so there is nothing to apply after it.
    createBucket(connectionId: string, request: CreateBucketRequest): Observable<CreatedBucket> {
        return from(this.getConnectionNonObservable(connectionId)).pipe(
            switchMap(connection => {
                // A record deleted in another window reads back as nothing.
                if (!connection) {
                    return throwError(() => new Error('This connection no longer exists.'));
                }
                if (parseBucketPath(connection.bucketPath).bucket) {
                    return throwError(() => new ScopedConnectionCreateError());
                }
                return this.s3LocalService.createBucket(connection, request.name, request.region);
            }),
        );
    }

    setCorsForAllBuckets(connectionId: string): Observable<CorsOutcome[]> {
        throw new Error('Method not implemented.');
    }

    private newConnection(connection: S3Connection): S3Connection {
        if (!connection) {
            return null;
        }
        return {
            connectionId: connection.connectionId,
            connectionName: connection.connectionName,
            type: connection.type,
            serviceEndpoint: connection.serviceEndpoint,
            pathStyle: connection.pathStyle,
            accessKey: connection.accessKey,
            secretKey: connection.secretKey,
            bucketList: connection.bucketList,
            bucketPath: connection.bucketPath,
            region: connection.region,
            assumeRole: connection.assumeRole,
            roleArn: connection.roleArn,
            externalId: connection.externalId,
            stsEndpoint: connection.stsEndpoint,
        }
    }
}
