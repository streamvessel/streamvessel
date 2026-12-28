package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.is;

import io.restassured.http.ContentType;
import io.restassured.response.ValidatableResponse;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * {@code POST /api/s3/object/upload-links} over a real socket: the same access rules as the single
 * internal upload link, applied to every key, and one refused key refusing the whole request.
 */
class UploadLinksE2ETest extends AbstractS3E2ETest {

    private static final String OWNER = "upload-links-owner@test.com";
    private static final String RECIPIENT = "upload-links-recipient@test.com";
    private static final String STRANGER = "upload-links-stranger@test.com";
    private static final String BUCKET = "upload-links-e2e-bucket";
    private static final HttpClient HTTP = HttpClient.newHttpClient();

    private Long ownerId;
    private UUID connectionId;
    private Session ownerSession;

    @BeforeEach
    void setUp() {
        freshBucket(BUCKET);
        ownerId = seedUser(OWNER);
        connectionId = seedConnection(ownerId, "upload-links");
        ownerSession = login(OWNER);
    }

    @Test
    void eachLinkUploadsItsOwnFile() throws Exception {
        List<String> keys = List.of("folder/one.txt", "folder/two.txt", "folder/sub/three.txt");

        List<Map<String, String>> links = uploadLinks(ownerSession, connectionId, BUCKET, keys)
                .statusCode(200)
                .body("expiresInMinutes", is(60))
                .extract()
                .path("links");

        assertThat(links).extracting(link -> link.get("key")).containsExactlyElementsOf(keys);
        for (Map<String, String> link : links) {
            byte[] content = ("content of " + link.get("key")).getBytes(StandardCharsets.UTF_8);
            HttpRequest put = HttpRequest.newBuilder(URI.create(link.get("url")))
                    .PUT(HttpRequest.BodyPublishers.ofByteArray(content))
                    .build();
            assertThat(HTTP.send(put, HttpResponse.BodyHandlers.discarding()).statusCode())
                    .isEqualTo(200);
            assertThat(readObject(BUCKET, link.get("key"))).isEqualTo(content);
        }
    }

    @Test
    void aBlankBucketIsA400BeforeTheConnectionIsResolved() {
        seedUser(STRANGER);
        uploadLinks(login(STRANGER), connectionId, " ", List.of("a.txt")).statusCode(400);
    }

    @Test
    void aStrangerGets404() {
        seedUser(STRANGER);
        uploadLinks(login(STRANGER), connectionId, BUCKET, List.of("a.txt")).statusCode(404);
    }

    @Test
    void tooManyKeysIsA400() {
        List<String> keys = IntStream.range(0, 101).mapToObj(i -> i + ".txt").toList();
        uploadLinks(ownerSession, connectionId, BUCKET, keys).statusCode(400);
    }

    @Test
    void aWriteRecipientSignsInsideTheirPrefixAndOneKeyOutsideRefusesTheLot() {
        Session recipient = shareWith(RECIPIENT, "projects/alpha", "WRITE");

        uploadLinks(recipient, connectionId, BUCKET, List.of("projects/alpha/a.txt", "projects/alpha/b.txt"))
                .statusCode(200);
        // The trailing slash a grant is normalised to keeps alpha-secret out.
        uploadLinks(recipient, connectionId, BUCKET, List.of("projects/alpha/a.txt", "projects/alpha-secret/b.txt"))
                .statusCode(403);
    }

    @Test
    void aReadRecipientGetsNoUploadLinks() {
        Session recipient = shareWith(RECIPIENT, "projects/alpha", "READ");

        uploadLinks(recipient, connectionId, BUCKET, List.of("projects/alpha/a.txt"))
                .statusCode(403);
    }

    @Test
    void aScopedConnectionRefusesAKeyOutsideItsScope() {
        UUID scoped = seedScopedConnection(ownerId, "upload-links-scoped", BUCKET + "/team/");

        uploadLinks(ownerSession, scoped, BUCKET, List.of("team/a.txt", "team/b.txt"))
                .statusCode(200);
        uploadLinks(ownerSession, scoped, BUCKET, List.of("team/a.txt", "other/b.txt"))
                .statusCode(403);
    }

    private Session shareWith(String recipientEmail, String keyPrefix, String permission) {
        seedUser(recipientEmail);
        as(ownerSession)
                .contentType(ContentType.JSON)
                .body(Map.of(
                        "connectionId", connectionId.toString(),
                        "recipientEmail", recipientEmail,
                        "bucket", BUCKET,
                        "keyPrefix", keyPrefix,
                        "permission", permission))
                .when()
                .post("/api/s3/shares")
                .then()
                .statusCode(200);
        Session recipient = login(recipientEmail);
        as(recipient)
                .when()
                .post("/api/s3/shares/received/" + connectionId + "/accept")
                .then()
                .statusCode(204);
        return recipient;
    }

    private ValidatableResponse uploadLinks(Session session, UUID connection, String bucket, List<String> keys) {
        return as(session)
                .queryParam("connectionId", connection.toString())
                .queryParam("bucket", bucket)
                .contentType(ContentType.JSON)
                .body(Map.of("keys", keys))
                .when()
                .post("/api/s3/object/upload-links")
                .then();
    }
}
