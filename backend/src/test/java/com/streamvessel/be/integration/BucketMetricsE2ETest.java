package com.streamvessel.be.integration;

import static org.hamcrest.Matchers.emptyOrNullString;
import static org.hamcrest.Matchers.not;

import io.restassured.http.ContentType;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * The Maintenance page's CloudWatch reading over a real socket: routing, parameters, and — unlike
 * the share-aware size endpoint — that a share grants no access here at all, because CloudWatch
 * cannot be narrowed to a prefix. MiniStack never answers a real {@code GetMetricData} call, so the
 * one reachable outcome here is {@code BucketMetricsService}'s own non-AWS refusal; its other two
 * refusals (403 AccessDenied, 409 no figure) are {@code BucketMetricsServiceTest}'s, against the
 * fake CloudWatch client seam.
 */
class BucketMetricsE2ETest extends AbstractS3E2ETest {

    private static final String OWNER = "metrics-e2e-owner@test.com";
    private static final String RECIPIENT = "metrics-e2e-recipient@test.com";
    private static final String BUCKET = "metrics-e2e-bucket";

    private UUID connectionId;
    private Session ownerSession;

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        Long ownerId = seedUser(OWNER);
        connectionId = seedConnection(ownerId, "metrics-e2e");
        ownerSession = login(OWNER);
    }

    /**
     * Pins one of {@code BucketMetricsService.read}'s {@code ResponseStatusException}s passing
     * through the controller unchanged: a MiniStack connection is not AWS, so it is refused before
     * any CloudWatch call is attempted. It also proves the owner's own call reaches the service at
     * all, rather than being stopped at the controller — the counterpart to the 404 below.
     */
    @Test
    void aNonAwsConnection_answers501WithoutBeingRewrapped() {
        as(ownerSession)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .when()
                .get("/api/s3/object/bucket/metrics")
                .then()
                .statusCode(501)
                // The body must carry the sentence, not just the status. Boot drops a
                // ResponseStatusException's reason unless server.error.include-message is set,
                // which is why these refusals are a BucketMetricsException with its own handler:
                // the frontend's card shows this message, and a bare "501" would leave it showing
                // Angular's own "Http failure response for <url>" boilerplate instead.
                .body("message", not(emptyOrNullString()));
    }

    /**
     * Owner-only, and not by accident: a connection merely shared with the caller must answer the
     * same not-found a wrong id would, never the 403 that would confirm the connection exists. This
     * is what actually separates this endpoint from the share-aware size endpoint beside it.
     */
    @Test
    void aConnectionSharedWithTheCaller_answersTheSameNotFoundAWrongIdDoes() {
        seedUser(RECIPIENT);
        Session recipientSession = login(RECIPIENT);
        shareScope(RECIPIENT, BUCKET, null, "READ");
        accept(recipientSession);

        as(recipientSession)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .when()
                .get("/api/s3/object/bucket/metrics")
                .then()
                .statusCode(404);

        as(ownerSession)
                .queryParam("connectionId", UUID.randomUUID().toString())
                .queryParam("bucket", BUCKET)
                .when()
                .get("/api/s3/object/bucket/metrics")
                .then()
                .statusCode(404);
    }

    @Test
    void missingBucket_isRefused() {
        as(ownerSession)
                .queryParam("connectionId", connectionId.toString())
                .when()
                .get("/api/s3/object/bucket/metrics")
                .then()
                .statusCode(400);
    }

    @Test
    void missingConnectionId_isRefused() {
        as(ownerSession)
                .queryParam("bucket", BUCKET)
                .when()
                .get("/api/s3/object/bucket/metrics")
                .then()
                .statusCode(400);
    }

    // --- helpers -------------------------------------------------------------

    private void shareScope(String recipientEmail, String bucket, String keyPrefix, String permission) {
        as(ownerSession)
                .contentType(ContentType.JSON)
                .body("""
                      {"connectionId":"%s","recipientEmail":"%s","bucket":%s,"keyPrefix":%s,"permission":"%s"}
                      """.formatted(
                                connectionId, recipientEmail, quoteOrNull(bucket), quoteOrNull(keyPrefix), permission))
                .when()
                .post("/api/s3/shares")
                .then()
                .statusCode(200);
    }

    private void accept(Session recipientSession) {
        as(recipientSession)
                .when()
                .post("/api/s3/shares/received/" + connectionId + "/accept")
                .then()
                .statusCode(204);
    }

    private static String quoteOrNull(String value) {
        return value == null ? "null" : "\"" + value + "\"";
    }
}
