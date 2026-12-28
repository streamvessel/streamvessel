package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.in;
import static org.hamcrest.Matchers.notNullValue;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.sync.RequestBody;

/**
 * The exposure endpoint over a real socket. MiniStack enforces neither request signing nor bucket
 * policy, so a bucket that refuses is not producible here — that case is {@code BucketExposureServiceTest}'s, against the fake probe seam. This tier covers
 * only what MiniStack can actually answer: routing, parameters, ownership and the response's shape.
 */
class BucketExposureE2ETest extends AbstractS3E2ETest {

    private static final String BUCKET = "exposure-e2e-bucket";
    private static final List<String> VERDICTS = List.of("public", "private", "unknown");

    private UUID connectionId;
    private Session session;

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        Long userId = seedUser("exposure-e2e@test.com");
        connectionId = seedConnection(userId, "exposure-e2e");
        session = login("exposure-e2e@test.com");
    }

    @Test
    void aBucketThatAnswers_returnsTheExposureShape() {
        String key = "e2e/probed.txt";
        adminS3().putObject(b -> b.bucket(BUCKET).key(key), RequestBody.fromString("hello"));

        String checkedAt = as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .when()
                .get("/api/s3/object/bucket/exposure")
                .then()
                .statusCode(200)
                .body("bucket", equalTo(BUCKET))
                .body("listing", in(VERDICTS))
                .body("objects", in(VERDICTS))
                // One object on the bucket, so key selection has nothing else to pick.
                .body("probedKey", equalTo(key))
                .body("checkedAt", notNullValue())
                .extract()
                .path("checkedAt");

        // A parseable ISO instant, never a raw/garbled timestamp, whatever the verdicts came back as.
        assertThat(Instant.parse(checkedAt)).isBefore(Instant.now().plusSeconds(60));
    }

    /** Owner-only: a share is not the caller's connection to probe, and must not be distinguishable
     *  from an id that was never valid — a 403 here would itself confirm the connection exists. */
    @Test
    void aConnectionTheCallerDoesNotOwn_answersTheSameNotFoundAWrongIdDoes() {
        Long otherUserId = seedUser("stranger-exposure@test.com");
        UUID strangerConnectionId = seedConnection(otherUserId, "stranger");
        Session stranger = login("stranger-exposure@test.com");

        as(stranger)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .when()
                .get("/api/s3/object/bucket/exposure")
                .then()
                .statusCode(404);

        as(stranger)
                .queryParam("connectionId", strangerConnectionId.toString())
                .queryParam("bucket", BUCKET)
                .when()
                .get("/api/s3/object/bucket/exposure")
                .then()
                .statusCode(200);

        as(session)
                .queryParam("connectionId", UUID.randomUUID().toString())
                .queryParam("bucket", BUCKET)
                .when()
                .get("/api/s3/object/bucket/exposure")
                .then()
                .statusCode(404);
    }

    @Test
    void missingBucket_isRefused() {
        as(session)
                .queryParam("connectionId", connectionId.toString())
                .when()
                .get("/api/s3/object/bucket/exposure")
                .then()
                .statusCode(400);
    }

    @Test
    void missingConnectionId_isRefused() {
        as(session)
                .queryParam("bucket", BUCKET)
                .when()
                .get("/api/s3/object/bucket/exposure")
                .then()
                .statusCode(400);
    }
}
