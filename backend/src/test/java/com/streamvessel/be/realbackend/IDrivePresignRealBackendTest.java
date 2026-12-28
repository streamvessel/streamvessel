package com.streamvessel.be.realbackend;

import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

/**
 * IDrive e2 presign correctness under the v2 SDK. IDrive is a custom S3-compatible endpoint, so
 * the gateway uses a path-style presigner pinned to that endpoint; this verifies a presigned
 * GET/PUT actually works against IDrive end-to-end (signature + path-style addressing), which
 * MiniStack (MinIO) only approximates.
 *
 * <p>Runs only via {@code realBackendTest} with credentials present; skips otherwise. Reads the
 * {@code IDRIVE_*} access key / secret / endpoint / bucket and needs object perms on the bucket.
 */
@EnabledIfEnvironmentVariable(named = "IDRIVE_SECRET_KEY", matches = ".+")
class IDrivePresignRealBackendTest extends AbstractPresignRealBackendTest {

    @Override
    protected String accessKey() {
        return System.getenv("IDRIVE_ACCESS_KEY");
    }

    @Override
    protected String secretKey() {
        return System.getenv("IDRIVE_SECRET_KEY");
    }

    @Override
    protected String endpoint() {
        return System.getenv("IDRIVE_ENDPOINT");
    }

    @Override
    protected String bucket() {
        return System.getenv("IDRIVE_BUCKET_NAME");
    }
}
