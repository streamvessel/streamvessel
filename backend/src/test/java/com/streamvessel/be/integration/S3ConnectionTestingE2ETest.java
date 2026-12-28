package com.streamvessel.be.integration;

import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.nullValue;

import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class S3ConnectionTestingE2ETest extends AbstractS3E2ETest {

    private static final String EMAIL = "testing@test.com";
    private static final String BUCKET = "conn-testing-bucket";
    // Must match app.chrome-extension.id in application-e2e.properties so the
    // app's MVC CORS allowlist (AppConfiguration#corsConfigurer) permits it.
    private static final String ALLOWED_ORIGIN = "chrome-extension://e2e-test-extension";

    private Long userId;
    private Session session;

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        userId = seedUser(EMAIL);
        session = login(EMAIL);
    }

    @Test
    void getBuckets_returnsWhatTheConnectionReaches() {
        UUID id = seedConnection(userId, "buckets");
        as(session)
                .when()
                .get("/api/s3/connections/" + id + "/buckets")
                .then()
                .statusCode(200)
                .body("$", hasItem(BUCKET));
    }

    @Test
    void setCorsForAllBuckets_withAllowedOrigin_returnsPerBucketOutcome() {
        // Scoped, not unscoped: CORS is applied to every bucket the connection reaches, and an
        // unscoped one reaches every bucket the shared container happens to hold.
        UUID id = seedScopedConnection(userId, "cors", BUCKET);
        // The app's MVC CORS allowlist only permits chrome-extension:// origins. A real allowed
        // origin passes CORS, reaches the controller, and CorsService attempts to set the rule on
        // the bucket via MiniStack. The endpoint is always 200 when reachable; the per-bucket
        // outcome (CONFIGURED / NOT_SUPPORTED / FAILED) is in the body, never a transport error.
        as(session)
                .header("Origin", ALLOWED_ORIGIN)
                .when()
                .post("/api/s3/connections/" + id + "/cors")
                .then()
                .statusCode(200)
                .body("size()", equalTo(1))
                .body("[0].bucket", equalTo(BUCKET))
                // MiniStack implements the S3 CORS API, so the rule is genuinely applied.
                .body("[0].status", equalTo("CONFIGURED"))
                .body("[0].error", nullValue());
    }

    @Test
    void setCorsForAllBuckets_withoutOrigin_returns400() {
        UUID id = seedConnection(userId, "cors-no-origin");
        // No Origin header -> there is no browser origin to allow -> the endpoint
        // rejects with 400 (rather than NPE-ing on a null origin -> 500).
        as(session).when().post("/api/s3/connections/" + id + "/cors").then().statusCode(400);
    }
}
