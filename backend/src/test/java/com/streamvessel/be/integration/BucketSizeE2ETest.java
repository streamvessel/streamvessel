package com.streamvessel.be.integration;

import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.nullValue;

import io.restassured.http.ContentType;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.sync.RequestBody;

/**
 * The Maintenance page's bucket-size chunk over a real socket: routing, parameters, and — unlike
 * the exposure and metrics endpoints — that a caller holding only a share is still measurable,
 * confined to the grant. The chunking and restart mechanics themselves are
 * {@code S3ServiceBucketSizeChunkTest}'s.
 */
class BucketSizeE2ETest extends AbstractS3E2ETest {

    private static final String OWNER = "size-e2e-owner@test.com";
    private static final String RECIPIENT = "size-e2e-recipient@test.com";
    private static final String STRANGER = "size-e2e-stranger@test.com";
    private static final String BUCKET = "size-e2e-bucket";

    private UUID connectionId;
    private Session ownerSession;

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        Long ownerId = seedUser(OWNER);
        connectionId = seedConnection(ownerId, "size-e2e");
        ownerSession = login(OWNER);
        adminS3().putObject(b -> b.bucket(BUCKET).key("projects/alpha/clip.mp4"), RequestBody.fromString("alpha"));
        adminS3()
                .putObject(
                        b -> b.bucket(BUCKET).key("projects/alpha-secret/leak.mp4"), RequestBody.fromString("secret"));
    }

    @Test
    void theOwnerCountsEveryObjectUnderTheGivenPrefix() {
        as(ownerSession)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("prefix", "")
                .when()
                .get("/api/s3/object/bucket/size")
                .then()
                .statusCode(200)
                .body("bucket", equalTo(BUCKET))
                .body("objects", equalTo(2))
                .body("bytes", equalTo(5 + 6))
                .body("nextToken", nullValue())
                .body("restarted", equalTo(false));
    }

    /**
     * Share-aware, unlike {@code /object/bucket/metrics}: a recipient scoped to one prefix still
     * gets a working count, and it is confined to what their grant covers rather than the whole
     * bucket — the owner's count above includes the sibling {@code projects/alpha-secret/} object,
     * this one must not.
     */
    @Test
    void aConnectionSharedWithTheCaller_isMeasurableScopedToTheirGrant() {
        seedUser(RECIPIENT);
        Session recipientSession = login(RECIPIENT);
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "READ");
        accept(recipientSession);

        as(recipientSession)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("prefix", "projects/alpha")
                .when()
                .get("/api/s3/object/bucket/size")
                .then()
                .statusCode(200)
                .body("bucket", equalTo(BUCKET))
                .body("objects", equalTo(1))
                .body("bytes", equalTo(5))
                .body("nextToken", nullValue())
                .body("restarted", equalTo(false));
    }

    /** The grant, not the caller's say-so, decides what is measurable — a prefix outside it is
     *  refused exactly like any other operation outside a share's scope. */
    @Test
    void aPrefixOutsideTheGrant_isRefused() {
        seedUser(RECIPIENT);
        Session recipientSession = login(RECIPIENT);
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "READ");
        accept(recipientSession);

        as(recipientSession)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("prefix", "projects/alpha-secret")
                .when()
                .get("/api/s3/object/bucket/size")
                .then()
                .statusCode(403);
    }

    @Test
    void aConnectionTheCallerHasNoAccessTo_is404() {
        seedUser(STRANGER);
        Session strangerSession = login(STRANGER);

        as(strangerSession)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .when()
                .get("/api/s3/object/bucket/size")
                .then()
                .statusCode(404);
    }

    @Test
    void missingBucket_isRefused() {
        as(ownerSession)
                .queryParam("connectionId", connectionId.toString())
                .when()
                .get("/api/s3/object/bucket/size")
                .then()
                .statusCode(400);
    }

    @Test
    void missingConnectionId_isRefused() {
        as(ownerSession)
                .queryParam("bucket", BUCKET)
                .when()
                .get("/api/s3/object/bucket/size")
                .then()
                .statusCode(400);
    }

    // --- helpers -------------------------------------------------------------

    private void shareScope(String recipientEmail, String bucket, String keyPrefix, String permission) {
        as(ownerSession)
                .contentType(ContentType.JSON)
                .body("""
                      {"connectionId":"%s","recipientEmail":"%s","bucket":"%s","keyPrefix":"%s","permission":"%s"}
                      """.formatted(connectionId, recipientEmail, bucket, keyPrefix, permission))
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
}
