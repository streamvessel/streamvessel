import { Observable } from 'rxjs';
import { ConnectionScope } from '../../common/connection-scope';
import { CompletedPart, ObjectAttributes, PartBody, PartRange, PresignedPart } from '../../service/dto/multipart';
import { S3Object } from '../../service/dto/s3-object';

/**
 * How one multipart upload's requests reach S3. The pipeline owns the plan, the windows, the
 * concurrency, the per-part retry and the manifest; a transport owns only the wire. The web
 * bundle PUTs to URLs the backend presigns; a device connection sends the SDK's own commands.
 */
export interface MultipartTransport {
    /** Opens the upload and returns its id. */
    create(scope: ConnectionScope, key: string, attributes?: ObjectAttributes): Observable<string>;

    /**
     * Readies a window of parts: the presigned transport signs them here, the SDK one has
     * nothing to do. Answers exactly the parts asked for, in any order — the pipeline checks.
     */
    prepare(scope: ConnectionScope, key: string, uploadId: string,
            partNumbers: number[]): Observable<PresignedPart[]>;

    /**
     * Sends one part: `range` is the span of the object it covers, as the pipeline planned it.
     * `body` is absent for a transport that reads the source itself (a server-side part copy).
     * `onProgress` reports this part's bytes so far, as often as the wire says.
     */
    put(scope: ConnectionScope, key: string, uploadId: string, part: PresignedPart, body: PartBody | undefined,
        range: PartRange, onProgress?: (loaded: number) => void): Observable<CompletedPart>;

    complete(scope: ConnectionScope, key: string, uploadId: string, parts: CompletedPart[],
             size: number): Observable<S3Object>;

    abort(scope: ConnectionScope, key: string, uploadId: string): Observable<unknown>;
}
