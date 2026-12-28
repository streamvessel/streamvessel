package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.hasSize;

import io.restassured.http.ContentType;
import io.restassured.path.json.JsonPath;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInfo;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.model.BucketVersioningStatus;

/**
 * Restore over a real socket: the owner lists a file's history, restores the first version on top
 * pinned to what they saw as current, and loses a restore whose pin went stale. A recipient sees
 * and restores history only where the owner set the share's History.
 */
class ObjectVersionRestoreE2ETest extends AbstractS3E2ETest {

    private static final String OWNER = "versions-e2e-owner@test.com";
    private static final String RECIPIENT = "versions-e2e-recipient@test.com";
    private static final String BUCKET_PREFIX = "versions-e2e-";
    private static final String KEY = "notes.txt";

    /** A bucket per test: emptying a versioned bucket only adds delete markers, so history would carry over. */
    private String bucket;

    private UUID connectionId;
    private Session ownerSession;

    @BeforeEach
    void seed(TestInfo test) {
        bucket = BUCKET_PREFIX + Integer.toHexString(test.getDisplayName().hashCode());
        freshBucket(bucket);
        adminS3()
                .putBucketVersioning(
                        b -> b.bucket(bucket).versioningConfiguration(v -> v.status(BucketVersioningStatus.ENABLED)));
        Long ownerId = seedUser(OWNER);
        connectionId = seedConnection(ownerId, "versions-e2e");
        ownerSession = login(OWNER);
        for (String text : new String[] {"one", "two", "three"}) {
            adminS3().putObject(b -> b.bucket(bucket).key(KEY).contentType("text/plain"), RequestBody.fromString(text));
        }
    }

    private JsonPath history(Session session) {
        return as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .queryParam("key", KEY)
                .when()
                .get("/api/s3/object/versions")
                .then()
                .statusCode(200)
                .extract()
                .jsonPath();
    }

    private String restoreBody(String versionId, String expectedCurrentVersionId) {
        return """
               {"key":"%s","versionId":"%s","expectedCurrentVersionId":"%s"}
               """.formatted(KEY, versionId, expectedCurrentVersionId);
    }

    @Test
    void theOwnerRestoresTheFirstVersionOnTopAndKeepsAllFour() {
        JsonPath before = history(ownerSession);
        assertThat(before.getList("versions")).hasSize(3);
        String current = before.getString("versions[0].versionId");
        String first = before.getString("versions[2].versionId");

        String restored = as(ownerSession)
                .contentType(ContentType.JSON)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .body(restoreBody(first, current))
                .when()
                .post("/api/s3/object/versions/restore")
                .then()
                .statusCode(200)
                .body("restoredFromVersionId", equalTo(first))
                .body("replacedVersionId", equalTo(current))
                .extract()
                .path("versionId");

        JsonPath after = history(ownerSession);
        assertThat(after.getList("versions")).hasSize(4);
        assertThat(after.getString("versions[0].versionId")).isEqualTo(restored);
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
        assertThat(content).isEqualTo("one");
    }

    @Test
    void aRestorePinnedToAStaleVersionIsAWriteConflict() {
        JsonPath seen = history(ownerSession);
        adminS3().putObject(b -> b.bucket(bucket).key(KEY), RequestBody.fromString("someone else's"));

        as(ownerSession)
                .contentType(ContentType.JSON)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .body(restoreBody(seen.getString("versions[2].versionId"), seen.getString("versions[0].versionId")))
                .when()
                .post("/api/s3/object/versions/restore")
                .then()
                .statusCode(412)
                .body("fieldErrors[0].errorCode", equalTo("WriteConflict"));
        assertThat(history(ownerSession).getList("versions")).hasSize(4);
    }

    @Test
    void anOldVersionReadsThroughItsOwnRoutes() {
        String first = history(ownerSession).getString("versions[2].versionId");

        String content = as(ownerSession)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .queryParam("key", KEY)
                .queryParam("versionId", first)
                .when()
                .get("/api/s3/object/versions/content")
                .then()
                .statusCode(200)
                .extract()
                .asString();
        assertThat(content).isEqualTo("one");
        as(ownerSession)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .queryParam("key", KEY)
                .queryParam("versionId", first)
                .when()
                .get("/api/s3/object/versions/metadata")
                .then()
                .statusCode(200)
                .body("metadata.find { it.key == 'x-amz-version-id' }.value", equalTo(first));
    }

    private Session recipientWith(String permission, String history) {
        seedUser(RECIPIENT);
        Session recipient = login(RECIPIENT);
        String historyField = history == null ? "" : ",\"history\":\"" + history + "\"";
        as(ownerSession)
                .contentType(ContentType.JSON)
                .body("""
                      {"connectionId":"%s","recipientEmail":"%s","bucket":"%s","keyPrefix":"","permission":"%s"%s}
                      """.formatted(connectionId, RECIPIENT, bucket, permission, historyField))
                .when()
                .post("/api/s3/shares")
                .then()
                .statusCode(200)
                .body("history", equalTo(history == null ? "NONE" : history));
        as(recipient)
                .when()
                .post("/api/s3/shares/received/" + connectionId + "/accept")
                .then()
                .statusCode(204);
        return recipient;
    }

    /** A share starts with No history: even a whole-bucket FULL share reads none of it. */
    @Test
    void aFullShareWithNoHistoryIsRefusedTheHistory() {
        Session recipient = recipientWith("FULL", null);

        as(recipient)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .queryParam("key", KEY)
                .when()
                .get("/api/s3/object/versions")
                .then()
                .statusCode(403);
        // The current file stays theirs to read.
        as(recipient)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .queryParam("mode", "all")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items", hasSize(1))
                .body("items[0].history", equalTo("NONE"));
    }

    /** Read and write with history: the recipient lists, restores pinned to what they saw, and the file is the old one. */
    @Test
    void aRecipientWithHistoryRestoresTheFirstVersion() {
        Session recipient = recipientWith("WRITE", "SEE");
        JsonPath before = history(recipient);
        assertThat(before.getList("versions")).hasSize(3);
        String current = before.getString("versions[0].versionId");
        String first = before.getString("versions[2].versionId");

        as(recipient)
                .contentType(ContentType.JSON)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .body(restoreBody(first, current))
                .when()
                .post("/api/s3/object/versions/restore")
                .then()
                .statusCode(200)
                .body("restoredFromVersionId", equalTo(first))
                .body("replacedVersionId", equalTo(current));

        assertThat(history(ownerSession).getList("versions")).hasSize(4);
        String content = as(recipient)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .queryParam("key", KEY)
                .when()
                .get("/api/s3/object/content")
                .then()
                .statusCode(200)
                .extract()
                .asString();
        assertThat(content).isEqualTo("one");
        // A WRITE share cannot delete a version for good.
        as(recipient)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .queryParam("key", KEY)
                .queryParam("versionId", first)
                .when()
                .delete("/api/s3/object/versions")
                .then()
                .statusCode(403);
    }

    /** Read only with history looks but cannot restore: restoring overwrites the file. */
    @Test
    void aReadOnlyRecipientWithHistoryCannotRestore() {
        Session recipient = recipientWith("READ", "SEE");
        JsonPath seen = history(recipient);

        as(recipient)
                .contentType(ContentType.JSON)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .body(restoreBody(seen.getString("versions[2].versionId"), seen.getString("versions[0].versionId")))
                .when()
                .post("/api/s3/object/versions/restore")
                .then()
                .statusCode(403);
    }

    /** Deleting versions for good needs Full, and Upload only takes no history. */
    @Test
    void theShareApiRefusesPurgeBelowFullAndHistoryOnUploadOnly() {
        seedUser(RECIPIENT);
        for (String[] body : new String[][] {{"WRITE", "PURGE"}, {"WRITE_ONLY", "SEE"}}) {
            as(ownerSession)
                    .contentType(ContentType.JSON)
                    .body("""
                          {"connectionId":"%s","recipientEmail":"%s","bucket":"%s","permission":"%s","history":"%s"}
                          """.formatted(connectionId, RECIPIENT, bucket, body[0], body[1]))
                    .when()
                    .post("/api/s3/shares")
                    .then()
                    .statusCode(400);
        }
    }
}
