package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.notNullValue;
import static org.hamcrest.Matchers.nullValue;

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

/** The owner sees what an Upload only person sent: the single PUT, the multipart upload, and only the owner. */
class ShareUploadsE2ETest extends AbstractS3E2ETest {

    private static final String BUCKET = "share-uploads-e2e-bucket";
    private static final String OWNER = "share-uploads-owner-e2e@test.com";
    private static final String RECIPIENT = "share-uploads-recipient-e2e@test.com";
    private static final HttpClient HTTP = HttpClient.newHttpClient();

    private Session owner;
    private Session recipient;
    private UUID connection;
    private String shareId;

    @BeforeEach
    void setUp() {
        freshBucket(BUCKET);
        Long ownerId = seedUser(OWNER);
        seedUser(RECIPIENT);
        connection = seedConnection(ownerId, "share-uploads-owner");
        owner = login(OWNER);
        recipient = login(RECIPIENT);
        shareId = as(owner)
                .contentType(ContentType.JSON)
                .body(Map.of(
                        "connectionId",
                        connection.toString(),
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
                .statusCode(200)
                .extract()
                .path("shareId");
        as(recipient)
                .when()
                .post("/api/s3/shares/received/" + connection + "/accept")
                .then()
                .statusCode(204);
    }

    @Test
    void aConfirmedSinglePutShowsAtOnceInTheOwnersPeopleList() throws Exception {
        Map<String, Object> link = signedLink("drop/brief.docx");
        assertThat(link.get("confirmUpload")).isEqualTo(true);
        assertThat(send((String) link.get("url"), headersOf(link.get("headers")), "brief"))
                .isEqualTo(200);

        as(recipient)
                .queryParam("connectionId", connection)
                .queryParam("bucket", BUCKET)
                .contentType(ContentType.JSON)
                .body(Map.of("keys", List.of("drop/brief.docx")))
                .when()
                .post("/api/s3/object/uploaded")
                .then()
                .statusCode(204);

        as(owner)
                .queryParam("connectionId", connection)
                .when()
                .get("/api/s3/shares")
                .then()
                .statusCode(200)
                .body("[0].lastUploadAt", notNullValue());
        uploads(owner)
                .then()
                .statusCode(200)
                .body("lastUploadAt", notNullValue())
                .body("files.size()", equalTo(1))
                .body("files[0].key", equalTo("drop/brief.docx"))
                .body("files[0].size", equalTo(5));
    }

    @Test
    void anUnconfirmedSinglePutIsFoundAtTheOwnersNextRead() throws Exception {
        Map<String, Object> link = signedLink("drop/notes.txt");
        assertThat(send((String) link.get("url"), headersOf(link.get("headers")), "notes!"))
                .isEqualTo(200);

        uploads(owner)
                .then()
                .statusCode(200)
                .body("files[0].key", equalTo("drop/notes.txt"))
                .body("files[0].size", equalTo(6));
    }

    @Test
    void aLinkThatWasNeverUsedShowsNothing() {
        signedLink("drop/never.txt");

        uploads(owner).then().statusCode(200).body("lastUploadAt", nullValue()).body("files.size()", equalTo(0));
    }

    @Test
    void aMultipartUploadIsRecordedWhenTheBackendCompletesIt() throws Exception {
        String key = "drop/video.mp4";
        String uploadId = multipart(key)
                .contentType(ContentType.JSON)
                .body(Map.of("contentType", "video/mp4"))
                .when()
                .post("/api/s3/object/multipart")
                .then()
                .statusCode(200)
                .extract()
                .path("uploadId");
        List<Map<String, Object>> parts = multipart(key)
                .queryParam("uploadId", uploadId)
                .contentType(ContentType.JSON)
                .body(Map.of("partNumbers", List.of(1)))
                .when()
                .post("/api/s3/object/multipart/parts")
                .then()
                .statusCode(200)
                .extract()
                .path("parts");
        String eTag = putPart((String) parts.getFirst().get("url"), "a short single part");
        multipart(key)
                .queryParam("uploadId", uploadId)
                .contentType(ContentType.JSON)
                .body(Map.of("parts", List.of(Map.of("partNumber", 1, "eTag", eTag))))
                .when()
                .post("/api/s3/object/multipart/complete")
                .then()
                .statusCode(200);

        uploads(owner).then().statusCode(200).body("files[0].key", equalTo(key)).body("files[0].size", equalTo(19));
    }

    @Test
    void onlyTheOwnerReadsWhatWasSent() {
        uploads(recipient).then().statusCode(404);
        Long strangerId = seedUser("share-uploads-stranger-e2e@test.com");
        seedConnection(strangerId, "share-uploads-stranger");
        uploads(login("share-uploads-stranger-e2e@test.com")).then().statusCode(404);
    }

    @Test
    void theOwnersOwnUploadsAreNotRecorded() {
        Map<String, Object> link = as(owner)
                .queryParam("connectionId", connection)
                .queryParam("bucket", BUCKET)
                .contentType(ContentType.JSON)
                .body(Map.of("keys", List.of("drop/mine.txt")))
                .when()
                .post("/api/s3/object/upload-links")
                .then()
                .statusCode(200)
                .extract()
                .path("links[0]");

        assertThat(link).doesNotContainKey("confirmUpload");
    }

    @Test
    void revokingTheShareDropsWhatItRecorded() throws Exception {
        Map<String, Object> link = signedLink("drop/brief.docx");
        send((String) link.get("url"), headersOf(link.get("headers")), "brief");
        uploads(owner).then().body("files.size()", equalTo(1));

        as(owner).when().delete("/api/s3/shares/" + shareId).then().statusCode(200);

        uploads(owner).then().statusCode(404);
    }

    private Map<String, Object> signedLink(String key) {
        return as(recipient)
                .queryParam("connectionId", connection)
                .queryParam("bucket", BUCKET)
                .contentType(ContentType.JSON)
                .body(Map.of("keys", List.of(key)))
                .when()
                .post("/api/s3/object/upload-links")
                .then()
                .statusCode(200)
                .extract()
                .path("links[0]");
    }

    private Response uploads(Session as) {
        return as(as).when().get("/api/s3/shares/" + shareId + "/uploads");
    }

    private io.restassured.specification.RequestSpecification multipart(String key) {
        return as(recipient)
                .queryParam("connectionId", connection)
                .queryParam("bucket", BUCKET)
                .queryParam("key", key);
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

    private static String putPart(String url, String body) throws Exception {
        HttpResponse<Void> response = HTTP.send(
                HttpRequest.newBuilder(URI.create(url))
                        .header("Content-Type", "application/octet-stream")
                        .PUT(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8))
                        .build(),
                HttpResponse.BodyHandlers.discarding());
        assertThat(response.statusCode()).isEqualTo(200);
        return response.headers().firstValue("ETag").orElseThrow();
    }
}
