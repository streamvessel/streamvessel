package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.equalTo;

import io.restassured.http.ContentType;
import io.restassured.response.Response;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.model.HeadObjectResponse;

class RelayLinksE2ETest extends AbstractS3E2ETest {

    private static final String SOURCE_BUCKET = "relay-source-e2e-bucket";
    private static final String DESTINATION_BUCKET = "relay-destination-e2e-bucket";
    private static final String USER = "relay-e2e@test.com";
    private static final String OWNER = "relay-owner-e2e@test.com";
    private static final String KEY = "repo/.git/objects/b5/3e";
    private static final HttpClient HTTP = HttpClient.newHttpClient();

    private Session session;
    private UUID sourceConnectionId;
    private UUID destinationConnectionId;

    @BeforeEach
    void setUp() {
        freshBucket(SOURCE_BUCKET);
        freshBucket(DESTINATION_BUCKET);
        Long userId = seedUser(USER);
        sourceConnectionId = seedConnection(userId, "relay-source");
        destinationConnectionId = seedConnection(userId, "relay-destination");
        session = login(USER);
        adminS3()
                .putObject(
                        request -> request.bucket(SOURCE_BUCKET)
                                .key(KEY)
                                .contentType("application/x-git-object")
                                .cacheControl("no-cache")
                                .metadata(Map.of("owner", "ada")),
                        RequestBody.fromBytes("a small git object".getBytes(StandardCharsets.UTF_8)));
    }

    @Test
    void oneCallCarriesASmallObjectAcrossWithItsAttributes() throws Exception {
        Map<String, Object> links = relayLinks(destinationConnectionId, "copy/" + KEY)
                .then()
                .statusCode(200)
                .extract()
                .as(Map.class);

        HttpResponse<byte[]> read = HTTP.send(
                HttpRequest.newBuilder(URI.create((String) links.get("sourceUrl")))
                        .GET()
                        .build(),
                HttpResponse.BodyHandlers.ofByteArray());

        @SuppressWarnings("unchecked")
        Map<String, Object> upload = (Map<String, Object>) links.get("upload");
        @SuppressWarnings("unchecked")
        Map<String, String> headers = (Map<String, String>) upload.get("headers");
        assertThat(upload.get("permission")).isEqualTo("FULL");
        HttpRequest.Builder put = HttpRequest.newBuilder(URI.create((String) upload.get("url")))
                .PUT(HttpRequest.BodyPublishers.ofByteArray(read.body()));
        headers.forEach(put::header);
        assertThat(HTTP.send(put.build(), HttpResponse.BodyHandlers.discarding())
                        .statusCode())
                .isEqualTo(200);

        assertThat(readObject(DESTINATION_BUCKET, "copy/" + KEY)).isEqualTo(read.body());
        HeadObjectResponse head = adminS3()
                .headObject(request -> request.bucket(DESTINATION_BUCKET).key("copy/" + KEY));
        assertThat(head.contentType()).isEqualTo("application/x-git-object");
        assertThat(head.cacheControl()).isEqualTo("no-cache");
        assertThat(head.metadata()).containsEntry("owner", "ada");
    }

    /** The new object's row is drawn from this level, so it must be the share's, not the connection's. */
    @Test
    void aWriteShareAnswersWriteForTheNewObject() {
        UUID shared = sharedDestination("inbox/", "WRITE");

        relayLinks(shared, "inbox/3e").then().statusCode(200).body("upload.permission", equalTo("WRITE"));
    }

    @Test
    void aReadShareGetsNoUploadLink() {
        UUID shared = sharedDestination("inbox/", "READ");

        relayLinks(shared, "inbox/3e").then().statusCode(403);
    }

    private Response relayLinks(UUID destination, String destinationKey) {
        return as(session)
                .queryParam("sourceConnectionId", sourceConnectionId)
                .queryParam("sourceBucket", SOURCE_BUCKET)
                .queryParam("sourceKey", KEY)
                .queryParam("connectionId", destination)
                .queryParam("bucket", DESTINATION_BUCKET)
                .queryParam("key", destinationKey)
                .when()
                .post("/api/s3/object/relay-links");
    }

    /** Another user's connection, shared with this one at {@code keyPrefix} and accepted. */
    private UUID sharedDestination(String keyPrefix, String permission) {
        UUID connection = seedConnection(seedUser(OWNER), "relay-owner");
        as(login(OWNER))
                .contentType(ContentType.JSON)
                .body(Map.of(
                        "connectionId", connection.toString(),
                        "recipientEmail", USER,
                        "bucket", DESTINATION_BUCKET,
                        "keyPrefix", keyPrefix,
                        "permission", permission))
                .when()
                .post("/api/s3/shares")
                .then()
                .statusCode(200);
        as(session)
                .when()
                .post("/api/s3/shares/received/" + connection + "/accept")
                .then()
                .statusCode(204);
        return connection;
    }
}
