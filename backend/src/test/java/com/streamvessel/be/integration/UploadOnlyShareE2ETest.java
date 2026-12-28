package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import io.restassured.http.ContentType;
import io.restassured.response.Response;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.sync.RequestBody;

/** A person shared a folder as Upload only adds new files over every web route, and does nothing else. */
class UploadOnlyShareE2ETest extends AbstractS3E2ETest {

    private static final String BUCKET = "upload-only-e2e-bucket";
    private static final String SOURCE_BUCKET = "upload-only-source-e2e-bucket";
    private static final String OWNER = "upload-only-owner-e2e@test.com";
    private static final String RECIPIENT = "upload-only-recipient-e2e@test.com";
    private static final String TAKEN = "drop/report.pdf";
    private static final HttpClient HTTP = HttpClient.newHttpClient();

    private Session recipient;
    private UUID shared;
    private UUID own;

    @BeforeEach
    void setUp() {
        freshBucket(BUCKET);
        freshBucket(SOURCE_BUCKET);
        Long ownerId = seedUser(OWNER);
        Long recipientId = seedUser(RECIPIENT);
        shared = seedConnection(ownerId, "upload-only-owner");
        own = seedConnection(recipientId, "upload-only-own");
        recipient = login(RECIPIENT);
        put(BUCKET, TAKEN, "the owner's report");
        put(SOURCE_BUCKET, "report.pdf", "the recipient's report");
        as(login(OWNER))
                .contentType(ContentType.JSON)
                .body(Map.of(
                        "connectionId",
                        shared.toString(),
                        "recipientEmail",
                        RECIPIENT,
                        "bucket",
                        BUCKET,
                        "keyPrefix",
                        "drop/",
                        "permission",
                        "WRITE_ONLY"))
                .when()
                .post("/api/s3/shares")
                .then()
                .statusCode(200);
        as(recipient)
                .when()
                .post("/api/s3/shares/received/" + shared + "/accept")
                .then()
                .statusCode(204);
    }

    @Test
    void aSmallFileGoesUpThroughTheBatchLinks() throws Exception {
        Map<String, Object> link = as(recipient)
                .queryParam("connectionId", shared)
                .queryParam("bucket", BUCKET)
                .contentType(ContentType.JSON)
                .body(Map.of("keys", List.of("drop/brief.docx")))
                .when()
                .post("/api/s3/object/upload-links")
                .then()
                .statusCode(200)
                .extract()
                .path("links[0]");

        assertThat(send((String) link.get("url"), headersOf(link.get("headers")), "brief"))
                .isEqualTo(200);
        assertThat(readObject(BUCKET, "drop/brief.docx")).isEqualTo("brief".getBytes(StandardCharsets.UTF_8));
    }

    @Test
    void aSmallFileGoesUpThroughTheSingleLink() throws Exception {
        Map<String, Object> link =
                uploadLink("drop/notes.txt").then().statusCode(200).extract().as(Map.class);

        assertThat(send((String) link.get("presignedLink"), headersOf(link.get("headers")), "notes"))
                .isEqualTo(200);
        assertThat(readObject(BUCKET, "drop/notes.txt")).isEqualTo("notes".getBytes(StandardCharsets.UTF_8));
    }

    @Test
    void aTakenNameIsRefusedOnEveryRouteAndTheOwnersFileStays() {
        uploadLink(TAKEN).then().statusCode(409);
        as(recipient)
                .queryParam("connectionId", shared)
                .queryParam("bucket", BUCKET)
                .contentType(ContentType.JSON)
                .body(Map.of("keys", List.of(TAKEN)))
                .when()
                .post("/api/s3/object/upload-links")
                .then()
                .statusCode(409);
        as(recipient)
                .queryParam("connectionId", shared)
                .queryParam("bucket", BUCKET)
                .queryParam("key", TAKEN)
                .contentType(ContentType.JSON)
                .body(Map.of())
                .when()
                .post("/api/s3/object/upload-link")
                .then()
                .statusCode(409);
        relayLinks(TAKEN).then().statusCode(409);

        assertThat(readObject(BUCKET, TAKEN)).isEqualTo("the owner's report".getBytes(StandardCharsets.UTF_8));
    }

    @Test
    void aCopyFromTheirOwnStorageLandsUnderAFreeName() {
        relayLinks("drop/report (1).pdf").then().statusCode(200);
    }

    @Test
    void theOwnersFilesCannotBeOpenedOrDeleted() {
        as(recipient)
                .queryParam("connectionId", shared)
                .queryParam("bucket", BUCKET)
                .queryParam("key", TAKEN)
                .queryParam("internal", true)
                .when()
                .get("/api/s3/object")
                .then()
                .statusCode(403);
        as(recipient)
                .queryParam("connectionId", shared)
                .queryParam("bucket", BUCKET)
                .queryParam("key", TAKEN)
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(403);

        assertThat(objectExists(BUCKET, TAKEN)).isTrue();
    }

    private Response uploadLink(String key) {
        return as(recipient)
                .queryParam("connectionId", shared)
                .queryParam("bucket", BUCKET)
                .queryParam("key", key)
                .queryParam("internal", true)
                .queryParam("upload", true)
                .when()
                .get("/api/s3/object");
    }

    private Response relayLinks(String key) {
        return as(recipient)
                .queryParam("sourceConnectionId", own)
                .queryParam("sourceBucket", SOURCE_BUCKET)
                .queryParam("sourceKey", "report.pdf")
                .queryParam("connectionId", shared)
                .queryParam("bucket", BUCKET)
                .queryParam("key", key)
                .when()
                .post("/api/s3/object/relay-links");
    }

    private void put(String bucket, String key, String body) {
        adminS3()
                .putObject(
                        request -> request.bucket(bucket).key(key),
                        RequestBody.fromBytes(body.getBytes(StandardCharsets.UTF_8)));
    }

    @SuppressWarnings("unchecked")
    private static Map<String, String> headersOf(Object headers) {
        return headers == null ? Map.of() : (Map<String, String>) headers;
    }

    private static int send(String url, Map<String, String> headers, String body) throws Exception {
        HttpRequest.Builder request =
                HttpRequest.newBuilder(URI.create(url)).PUT(HttpRequest.BodyPublishers.ofString(body));
        headers.forEach(request::header);
        return HTTP.send(request.build(), HttpResponse.BodyHandlers.discarding())
                .statusCode();
    }
}
