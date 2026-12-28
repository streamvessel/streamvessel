import { ConnectionService } from "./connection.service";
import { Observable } from "rxjs";
import { S3Connection } from "./dto/S3Connection";
import { Connection } from "./dto/connection";
import { TestConnectionResult } from "./dto/TestConnectionResult";
import { CorsOutcome } from "./dto/CorsOutcome";
import { ProviderId } from "@stream-vessel/s3-endpoint-kit";
import { ConnectionTestContext } from "../../../service/analytics.service";
import { CreateBucketRequest, CreatedBucket } from "./dto/CreatedBucket";

/**
 * Analytics-only description of the attempt, since neither field survives on the payload:
 * the form strips `provider` before testing, and 'create' vs 'edit' is a property of the
 * dialog rather than the connection.
 */
export interface ConnectionTestAttempt {
    provider?: ProviderId;
    context?: ConnectionTestContext;
    /** The test the dialog runs by itself on opening a saved connection, not one the user asked for. */
    auto?: boolean;
}

/**
 * What createConnection answers: the CORS outcomes for the new connection's buckets, plus the
 * id it was given. `connectionId` is optional and never thrown for — an older backend
 * cannot name the connection it just made, and an absent id simply means the caller
 * skips its follow-up, not that the save failed. The local concrete always has one: it mints
 * the uuid itself.
 */
export interface CreateConnectionResult {
    corsOutcomes: CorsOutcome[];
    connectionId?: string;
}

export interface S3ConnectionService extends ConnectionService {

    /** Every connector. Only S3 records carry keys, so callers narrow before reading one. */
    getConnections(includeShared?: boolean): Observable<Connection[]>

    getConnection(connectionId: string): Observable<S3Connection>

    // Create/update/setCors report the per-bucket CORS outcome;
    // older backends return an empty body, which surfaces as null. Create carries it
    // inside a CreatedConnection and is unwrapped at the boundary.
    createConnection(s3Connection: S3Connection): Observable<CreateConnectionResult>

    updateConnection(s3Connection: S3Connection): Observable<CorsOutcome[]>

    // The provider cannot be derived from the endpoint: MinIO and 'other' have no host
    // grammar to infer from, so the dialog has to say which tile the user picked.
    testConnection(s3Connection: S3Connection, newSecretKey: boolean, attempt?: ConnectionTestAttempt): Observable<TestConnectionResult>

    deleteConnection(connectionId: string): Observable<string>

    getBuckets(connectionId: string): Observable<string[]>

    /** Owner-only on the backend, and refused for a scoped connection on every target: the new
     *  bucket would sit outside the one the connection is limited to. */
    createBucket(connectionId: string, request: CreateBucketRequest): Observable<CreatedBucket>

    setCorsForAllBuckets(connectionId: string): Observable<CorsOutcome[]>
}
