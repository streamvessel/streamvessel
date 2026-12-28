package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.nullValue;

import io.restassured.http.ContentType;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInfo;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.model.BucketVersioningStatus;

/**
 * Deleted files over a real socket: the owner deletes a file twice, finds it in the history listing,
 * undeletes it, and purges an old version. A FULL share's recipient is refused both.
 */
class ObjectVersionUndeleteE2ETest extends AbstractS3E2ETest {

    private static final String OWNER = "undelete-e2e-owner@test.com";
    private static final String RECIPIENT = "undelete-e2e-recipient@test.com";
    private static final String KEY = "docs/notes.txt";

    private String bucket;
    private UUID connectionId;
    private Session ownerSession;

    @BeforeEach
    void seed(TestInfo test) {
        bucket = "undelete-e2e-" + Integer.toHexString(test.getDisplayName().hashCode());
        freshBucket(bucket);
        adminS3()
                .putBucketVersioning(
                        b -> b.bucket(bucket).versioningConfiguration(v -> v.status(BucketVersioningStatus.ENABLED)));
        connectionId = seedConnection(seedUser(OWNER), "undelete-e2e");
        ownerSession = login(OWNER);
        adminS3().putObject(b -> b.bucket(bucket).key(KEY), RequestBody.fromString("one"));
        adminS3().putObject(b -> b.bucket(bucket).key(KEY), RequestBody.fromString("two"));
        adminS3().deleteObject(b -> b.bucket(bucket).key(KEY));
        adminS3().deleteObject(b -> b.bucket(bucket).key(KEY));
    }

    private int statusOfUndelete(Session session, String body) {
        return as(session)
                .contentType(ContentType.JSON)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .body(body)
                .when()
                .post("/api/s3/object/versions/undelete")
                .then()
                .extract()
                .statusCode();
    }

    @Test
    void theOwnerUndeletesAFileDeletedTwiceByItsFolder() {
        // Show deleted lists the folder from its history: the latest entry is the delete marker.
        as(ownerSession)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .queryParam("prefix", "docs/")
                .queryParam("delimiter", "/")
                .when()
                .get("/api/s3/object/versions")
                .then()
                .statusCode(200)
                .body("versions[0].key", equalTo(KEY))
                .body("versions[0].deleteMarker", equalTo(true))
                .body("versions[0].latest", equalTo(true));

        as(ownerSession)
                .contentType(ContentType.JSON)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .body("""
                      {"prefix":"docs/"}
                      """)
                .when()
                .post("/api/s3/object/versions/undelete")
                .then()
                .statusCode(200)
                .body("restored", contains(KEY))
                .body("nextKeyMarker", nullValue());

        String content = as(ownerSession)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .queryParam("key", KEY)
                .when()
                .get("/api/s3/object/content")
                .then()
                .statusCode(200)
                .extract()
                .asString();
        assertThat(content).isEqualTo("two");
    }

    @Test
    void theOwnerPurgesAnOldVersionForGood() {
        as(ownerSession)
                .contentType(ContentType.JSON)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .body("""
                      {"keys":["%s"]}
                      """.formatted(KEY))
                .when()
                .post("/api/s3/object/versions/undelete")
                .then()
                .statusCode(200)
                .body("restored", contains(KEY));
        String oldest = adminS3().listObjectVersions(b -> b.bucket(bucket).prefix(KEY)).versions().stream()
                .filter(v -> !v.isLatest())
                .findFirst()
                .orElseThrow()
                .versionId();

        as(ownerSession)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .queryParam("key", KEY)
                .queryParam("versionId", oldest)
                .when()
                .delete("/api/s3/object/versions")
                .then()
                .statusCode(204);

        assertThat(adminS3()
                        .listObjectVersions(b -> b.bucket(bucket).prefix(KEY))
                        .versions())
                .hasSize(1);
    }

    @Test
    void aFullShareRecipientIsRefusedUndeleteAndPurge() {
        seedUser(RECIPIENT);
        Session recipient = login(RECIPIENT);
        as(ownerSession)
                .contentType(ContentType.JSON)
                .body("""
                      {"connectionId":"%s","recipientEmail":"%s","bucket":"%s","keyPrefix":"","permission":"FULL"}
                      """.formatted(connectionId, RECIPIENT, bucket))
                .when()
                .post("/api/s3/shares")
                .then()
                .statusCode(200);
        as(recipient)
                .when()
                .post("/api/s3/shares/received/" + connectionId + "/accept")
                .then()
                .statusCode(204);

        assertThat(statusOfUndelete(recipient, "{\"keys\":[\"" + KEY + "\"]}")).isEqualTo(403);
        as(recipient)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .queryParam("key", KEY)
                .queryParam("versionId", "anything")
                .when()
                .delete("/api/s3/object/versions")
                .then()
                .statusCode(403);
        assertThat(adminS3()
                        .listObjectVersions(b -> b.bucket(bucket).prefix(KEY))
                        .deleteMarkers())
                .hasSize(2);
    }
}
