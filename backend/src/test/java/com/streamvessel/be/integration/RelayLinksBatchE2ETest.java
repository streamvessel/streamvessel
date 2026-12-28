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
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.sync.RequestBody;

/**
 * {@code POST /api/s3/object/relay-links/batch} over a real socket: the single relay route's links
 * for many objects at once, each checked as that route checks it, one refused object refusing all.
 */
class RelayLinksBatchE2ETest extends AbstractS3E2ETest {

    private static final String SOURCE_BUCKET = "relay-batch-source-e2e-bucket";
    private static final String DESTINATION_BUCKET = "relay-batch-destination-e2e-bucket";
    private static final String USER = "relay-batch-e2e@test.com";
    private static final String OWNER = "relay-batch-owner-e2e@test.com";
    private static final String STRANGER = "relay-batch-stranger-e2e@test.com";
    private static final List<String> KEYS = List.of("docs/a.txt", "docs/b.txt", "docs/nested/c.txt");
    private static final HttpClient HTTP = HttpClient.newHttpClient();

    private Session session;
    private UUID sourceConnectionId;
    private UUID destinationConnectionId;

    @BeforeEach
    void setUp() {
        freshBucket(SOURCE_BUCKET);
        freshBucket(DESTINATION_BUCKET);
        Long userId = seedUser(USER);
        sourceConnectionId = seedConnection(userId, "relay-batch-source");
        destinationConnectionId = seedConnection(userId, "relay-batch-destination");
        session = login(USER);
        KEYS.forEach(key -> adminS3()
                .putObject(
                        request -> request.bucket(SOURCE_BUCKET)
                                .key(key)
                                .contentType("text/plain")
                                .metadata(Map.of("owner", "ada")),
                        RequestBody.fromString("content of " + key)));
    }

    @Test
    void eachRelayCarriesItsOwnObjectAcross() throws Exception {
        List<Map<String, Object>> relays = relayLinksBatch(
                        session, destinationConnectionId, DESTINATION_BUCKET, pairs())
                .statusCode(200)
                .body("expiresInMinutes", is(60))
                .extract()
                .path("relays");

        assertThat(relays).extracting(relay -> relay.get("sourceKey")).containsExactlyElementsOf(KEYS);
        for (Map<String, Object> relay : relays) {
            @SuppressWarnings("unchecked")
            Map<String, Object> links = (Map<String, Object>) relay.get("links");
            byte[] read = HTTP.send(
                            HttpRequest.newBuilder(URI.create((String) links.get("sourceUrl")))
                                    .GET()
                                    .build(),
                            HttpResponse.BodyHandlers.ofByteArray())
                    .body();
            @SuppressWarnings("unchecked")
            Map<String, Object> upload = (Map<String, Object>) links.get("upload");
            @SuppressWarnings("unchecked")
            Map<String, String> headers = (Map<String, String>) upload.get("headers");
            HttpRequest.Builder put = HttpRequest.newBuilder(URI.create((String) upload.get("url")))
                    .PUT(HttpRequest.BodyPublishers.ofByteArray(read));
            headers.forEach(put::header);
            assertThat(HTTP.send(put.build(), HttpResponse.BodyHandlers.discarding())
                            .statusCode())
                    .isEqualTo(200);

            String key = (String) relay.get("key");
            assertThat(new String(readObject(DESTINATION_BUCKET, key), StandardCharsets.UTF_8))
                    .isEqualTo("content of " + relay.get("sourceKey"));
            assertThat(adminS3()
                            .headObject(request ->
                                    request.bucket(DESTINATION_BUCKET).key(key))
                            .metadata())
                    .containsEntry("owner", "ada");
        }
    }

    @Test
    void oneMissingSourceRefusesTheWholeRequest() {
        List<Map<String, String>> objects = new ArrayList<>(pairs());
        objects.add(Map.of("sourceKey", "docs/missing.txt", "key", "copy/missing.txt"));

        relayLinksBatch(session, destinationConnectionId, DESTINATION_BUCKET, objects)
                .statusCode(404);
    }

    @Test
    void aReadShareAtTheDestinationGetsNoRelays() {
        UUID shared = sharedDestination("copy/", "READ");

        relayLinksBatch(session, shared, DESTINATION_BUCKET, pairs()).statusCode(403);
    }

    @Test
    void aWriteShareAtTheDestinationGetsWriteRelays() {
        UUID shared = sharedDestination("copy/", "WRITE");

        relayLinksBatch(session, shared, DESTINATION_BUCKET, pairs())
                .statusCode(200)
                .body("relays.links.upload.permission", is(List.of("WRITE", "WRITE", "WRITE")));
    }

    @Test
    void aBlankDestinationBucketIsA400() {
        relayLinksBatch(session, destinationConnectionId, " ", pairs()).statusCode(400);
    }

    @Test
    void aStrangerGets404() {
        seedUser(STRANGER);
        relayLinksBatch(login(STRANGER), destinationConnectionId, DESTINATION_BUCKET, pairs())
                .statusCode(404);
    }

    /** Each end is checked on its own: owning one connection does not open the other. */
    @Test
    void aDestinationTheCallerCannotReachIs404EvenFromTheirOwnSource() {
        UUID foreign = seedConnection(seedUser(OWNER), "relay-batch-foreign");

        relayLinksBatchBetween(session, sourceConnectionId, foreign, DESTINATION_BUCKET, pairs())
                .statusCode(404);
    }

    @Test
    void aSourceTheCallerCannotReachIs404EvenToTheirOwnDestination() {
        UUID foreign = seedConnection(seedUser(OWNER), "relay-batch-foreign");

        relayLinksBatchBetween(session, foreign, destinationConnectionId, DESTINATION_BUCKET, pairs())
                .statusCode(404);
    }

    @Test
    void tooManyObjectsIsA400() {
        List<Map<String, String>> objects = IntStream.range(0, 101)
                .mapToObj(i -> Map.of("sourceKey", "docs/a.txt", "key", "copy/" + i + ".txt"))
                .toList();

        relayLinksBatch(session, destinationConnectionId, DESTINATION_BUCKET, objects)
                .statusCode(400);
    }

    private static List<Map<String, String>> pairs() {
        return KEYS.stream()
                .map(key -> Map.of("sourceKey", key, "key", "copy/" + key))
                .toList();
    }

    private ValidatableResponse relayLinksBatch(
            Session caller, UUID destination, String bucket, List<Map<String, String>> objects) {
        return relayLinksBatchBetween(caller, sourceConnectionId, destination, bucket, objects);
    }

    private ValidatableResponse relayLinksBatchBetween(
            Session caller, UUID source, UUID destination, String bucket, List<Map<String, String>> objects) {
        return as(caller)
                .queryParam("sourceConnectionId", source)
                .queryParam("sourceBucket", SOURCE_BUCKET)
                .queryParam("connectionId", destination)
                .queryParam("bucket", bucket)
                .contentType(ContentType.JSON)
                .body(Map.of("objects", objects))
                .when()
                .post("/api/s3/object/relay-links/batch")
                .then();
    }

    /** Another user's connection, shared with this one at {@code keyPrefix} and accepted. */
    private UUID sharedDestination(String keyPrefix, String permission) {
        UUID connection = seedConnection(seedUser(OWNER), "relay-batch-owner");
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
