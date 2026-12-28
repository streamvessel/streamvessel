import { S3Bucket } from './s3Bucket';
import { CorsStatus } from './CorsOutcome';
import { EndpointBucketDetection } from '@stream-vessel/s3-endpoint-kit';

export type TestConnectionResult = (
    | { mode: 'unscoped'; buckets: S3Bucket[] }
    // The bucket's CORS comes only from the backend: a device connection needs none.
    | { mode: 'scoped'; bucket: string; prefix: string; corsStatus?: CorsStatus; corsError?: string | null }
) & {
    /**
     * Present when the test confirmed the typed endpoint was bucket-scoped
     * (server returned `x-amz-bucket-region`, or a bucket-shaped error Resource).
     * Surfaced to the UI as the "fix and save" affordance. Optional & additive —
     * the web (backend) test response can populate this later without breaking
     * existing consumers.
     */
    endpointBucketScope?: EndpointBucketDetection;
    /**
     * The region the test actually succeeded in, when the connector had to learn one. The
     * form adopts it, so a blank or wrong region is corrected before it is saved rather than
     * failing the first browse. Absent from the backend's response.
     */
    region?: string;
};
