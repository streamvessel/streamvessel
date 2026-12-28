package com.streamvessel.be.realbackend;

import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

/**
 * AWS S3 presign correctness under the v2 SDK — the migration's §6 caveat. A presigned URL embeds
 * its SigV4 region and a browser fetching it can't follow a cross-region redirect, so the
 * presigner must sign for the bucket's real region (resolved per bucket via {@code GetBucketLocation}).
 * A non-2xx here means it signed for the wrong region.
 *
 * <p>To exercise the global-endpoint case, point {@code AWS_BUCKET_NAME} at a <b>non-us-east-1</b>
 * bucket and leave {@code AWS_ENDPOINT} empty; a regional {@code AWS_ENDPOINT} matching the bucket
 * is the correct-by-construction case. Needs {@code s3:GetBucketLocation} plus object perms.
 *
 * <p>Runs only via {@code realBackendTest} with credentials present; skips otherwise.
 */
@EnabledIfEnvironmentVariable(named = "AWS_SECRET_KEY", matches = ".+")
class AwsPresignRealBackendTest extends AbstractPresignRealBackendTest {

    @Override
    protected String accessKey() {
        return System.getenv("AWS_ACCESS_KEY");
    }

    @Override
    protected String secretKey() {
        return System.getenv("AWS_SECRET_KEY");
    }

    @Override
    protected String endpoint() {
        return orEmpty(System.getenv("AWS_ENDPOINT")); // empty => AWS global endpoint
    }

    @Override
    protected String bucket() {
        return System.getenv("AWS_BUCKET_NAME");
    }
}
