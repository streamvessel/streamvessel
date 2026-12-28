package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.containsInAnyOrder;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.nullValue;

import io.restassured.http.ContentType;
import io.restassured.specification.RequestSpecification;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.sync.RequestBody;

/**
 * A connection the owner restricted to one {@code bucket/prefix/}, driven over a real socket.
 *
 * <p>The web app delivers its half of this by leaving out the mechanism — no up-navigation, no
 * bucket picker — which anyone with devtools can put back. These are the tests that say the
 * restriction survives a request the UI would never send.
 */
class ScopedConnectionE2ETest extends AbstractS3E2ETest {

    private static final String EMAIL = "scoped-owner@test.com";
    private static final String BUCKET = "scoped-bucket";
    private static final String OTHER_BUCKET = "scoped-other-bucket";
    private static final String SCOPE = BUCKET + "/team/";

    private UUID connectionId;
    private Session session;

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        freshBucket(OTHER_BUCKET);
        Long userId = seedUser(EMAIL);
        connectionId = seedScopedConnection(userId, "scoped", SCOPE);
        session = login(EMAIL);
        putObject(BUCKET, "team/clip.mp4", "inside");
        putObject(BUCKET, "elsewhere/secret.mp4", "outside");
        putObject(OTHER_BUCKET, "team/other.mp4", "other bucket");
    }

    private void putObject(String bucket, String key, String content) {
        adminS3().putObject(b -> b.bucket(bucket).key(key), RequestBody.fromString(content));
    }

    private RequestSpecification onConnection(String bucket) {
        return as(session).queryParam("connectionId", connectionId.toString()).queryParam("bucket", bucket);
    }

    // --- inside the scope, everything works as before ------------------------------------------

    @Test
    void theScopedPrefixListsAndDownloadsNormally() {
        onConnection(BUCKET)
                .queryParam("path", "team")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.key", hasItem("team/clip.mp4"));

        byte[] body = onConnection(BUCKET)
                .queryParam("key", "team/clip.mp4")
                .when()
                .get("/api/s3/object/content")
                .then()
                .statusCode(200)
                .extract()
                .asByteArray();
        assertThat(body).isEqualTo("inside".getBytes());
    }

    /** Nothing is downgraded inside the scope — it restricts where, not what. */
    @Test
    void writesAndDeletesStillWorkInsideTheScope() {
        onConnection(BUCKET)
                .queryParam("key", "team/new.txt")
                .multiPart("file", "new.txt", "hello".getBytes(), "text/plain")
                .when()
                .post("/api/s3/object/content")
                .then()
                .statusCode(200);
        assertThat(objectExists(BUCKET, "team/new.txt")).isTrue();

        onConnection(BUCKET)
                .queryParam("key", "team/new.txt")
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(200);
        assertThat(objectExists(BUCKET, "team/new.txt")).isFalse();
    }

    // --- outside it, the request is refused before S3 is touched -------------------------------

    @Test
    void aSiblingPrefixOnTheSameBucketIsRefused() {
        onConnection(BUCKET)
                .queryParam("key", "elsewhere/secret.mp4")
                .when()
                .get("/api/s3/object/content")
                .then()
                .statusCode(403);

        assertThat(objectExists(BUCKET, "elsewhere/secret.mp4")).isTrue();
    }

    @Test
    void anotherBucketOnTheSameCredentialsIsRefused() {
        onConnection(OTHER_BUCKET)
                .queryParam("key", "team/other.mp4")
                .when()
                .get("/api/s3/object/content")
                .then()
                .statusCode(403);
    }

    @Test
    void aDeleteOutsideTheScopeRemovesNothing() {
        onConnection(BUCKET)
                .queryParam("key", "elsewhere/secret.mp4")
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(403);

        assertThat(objectExists(BUCKET, "elsewhere/secret.mp4")).isTrue();
    }

    @Test
    void anUploadOutsideTheScopeWritesNothing() {
        onConnection(BUCKET)
                .queryParam("key", "elsewhere/planted.txt")
                .multiPart("file", "planted.txt", "nope".getBytes(), "text/plain")
                .when()
                .post("/api/s3/object/content")
                .then()
                .statusCode(403);

        assertThat(objectExists(BUCKET, "elsewhere/planted.txt")).isFalse();
    }

    /** A URL handed to the browser outlives the request that made it, so this one is never made. */
    @Test
    void noPresignedUrlIsIssuedForAKeyOutsideTheScope() {
        onConnection(BUCKET)
                .queryParam("key", "elsewhere/secret.mp4")
                .when()
                .get("/api/s3/object")
                .then()
                .statusCode(403);
    }

    @Test
    void aCopyOutOfTheScopeIsRefusedAndCopiesNothing() {
        String body = """
                {"sourceBucket":"%s","sourceKey":"team/clip.mp4",
                 "destinationBucket":"%s","destinationKey":"elsewhere/copy.mp4","deleteAfterCopy":false}
                """.formatted(BUCKET, BUCKET);

        as(session)
                .queryParam("connectionId", connectionId.toString())
                .contentType(ContentType.JSON)
                .body(body)
                .when()
                .post("/api/s3/object/copy")
                .then()
                .statusCode(403);

        assertThat(objectExists(BUCKET, "elsewhere/copy.mp4")).isFalse();
        assertThat(objectExists(BUCKET, "team/clip.mp4")).isTrue();
    }

    /**
     * Listing above the scope shows the way down to it and nothing else that lives there, plus the
     * listed folder's own row. That row is keyed by the listed prefix — "" at a bucket root — and
     * reports null here: the owner is outside their own scope, so nothing may happen at the root.
     * Where the row sits in the list is not part of the contract, so the key set is unordered.
     */
    @Test
    void listingTheBucketRootExposesOnlyTheRouteToTheScope() {
        onConnection(BUCKET)
                .queryParam("path", "")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.key", containsInAnyOrder("team/", ""))
                .body("items.find { it.key == '' }.permission", nullValue());
    }

    @Test
    void theBucketPickerSeesOnlyTheScopedBucket() {
        as(session)
                .when()
                .get("/api/s3/connections/" + connectionId + "/buckets")
                .then()
                .statusCode(200)
                .body("$", contains(BUCKET));
    }
}
