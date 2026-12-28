package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.notNullValue;

import io.restassured.http.ContentType;
import io.restassured.response.Response;
import io.restassured.specification.RequestSpecification;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * The four multipart endpoints over a real socket, including the part PUTs a browser would make
 * against the presigned URLs the backend hands back.
 */
class PresignedMultipartUploadE2ETest extends AbstractS3E2ETest {

    private static final String BUCKET = "multipart-e2e-bucket";

    /** S3's per-part floor, which only a <em>non-final</em> part has to clear — so only the
     *  multi-part reassembly test pays for it. */
    private static final int PART_SIZE = 5 * 1024 * 1024;

    /** A lone part is a final part, so these tests are exempt from the floor and nothing they
     *  assert scales with the payload. */
    private static final int SMALL_PART = 64 * 1024;

    /** One per JVM: each client owns a connection pool and its threads, and nothing closes a
     *  per-part one. */
    private static final HttpClient HTTP = HttpClient.newHttpClient();

    private Session session;
    private UUID connectionId;

    @BeforeEach
    void setUp() {
        freshBucket(BUCKET);
        Long userId = seedUser("multipart-e2e@test.com");
        connectionId = seedConnection(userId, "multipart-e2e");
        session = login("multipart-e2e@test.com");
    }

    @Test
    void fullMultipartUpload_createPresignUploadComplete_storesTheObject() throws Exception {
        String key = "e2e/multipart.bin";
        byte[] payload = randomBytes(PART_SIZE + 1024, 11);

        String uploadId = createUpload(session, key);

        // Requested out of ascending order so that picking a URL by list position (rather than by
        // its partNumber field) would silently wire the wrong bytes to the wrong part.
        List<Map<String, Object>> parts = presignParts(session, key, uploadId, List.of(2, 1));

        String firstETag = putPart(urlForPart(parts, 1), Arrays.copyOfRange(payload, 0, PART_SIZE));
        String secondETag = putPart(urlForPart(parts, 2), Arrays.copyOfRange(payload, PART_SIZE, payload.length));

        complete(
                        session,
                        key,
                        uploadId,
                        List.of(
                                Map.of("partNumber", 1, "eTag", firstETag),
                                Map.of("partNumber", 2, "eTag", secondETag)))
                .then()
                .statusCode(200)
                .body("key", equalTo(key))
                .body("size", notNullValue());

        assertThat(objectExists(BUCKET, key)).isTrue();
        assertThat(readObject(BUCKET, key))
                .as("the completed object reassembles the parts in order, byte-for-byte")
                .isEqualTo(payload);
    }

    /** design §8: a real client-part error from the storage backend must arrive with the S3 error
     *  code in the body, not just a bare {@code {"status":400,"error":"Bad Request"}} — that's the
     *  only way the front end can tell EntityTooSmall (futile to retry) from InvalidPart (worth a
     *  retry).
     *
     *  Provoked with {@code InvalidPart}: MiniStack validates the ETag against the part it
     *  actually stored, so a deliberately wrong ETag on an otherwise-valid single part fails
     *  without needing a 5 MiB fixture to trip {@code EntityTooSmall}. */
    @Test
    void complete_withAMismatchedPartETag_is400WithTheS3ErrorCode() throws Exception {
        String key = "e2e/mismatched-etag.bin";

        String uploadId = createUpload(session, key);
        putPart(urlForPart(presignParts(session, key, uploadId, List.of(1)), 1), randomBytes(SMALL_PART, 19));

        complete(
                        session,
                        key,
                        uploadId,
                        List.of(Map.of("partNumber", 1, "eTag", "\"0000000000000000000000000000dead\"")))
                .then()
                .statusCode(400)
                .body("status", equalTo(400))
                .body("error", equalTo("Bad Request"))
                .body("s3ErrorCode", equalTo("InvalidPart"));
    }

    @Test
    void abort_afterAPartWasUploaded_leavesNoObject() throws Exception {
        String key = "e2e/aborted.bin";

        String uploadId = createUpload(session, key);
        putPart(urlForPart(presignParts(session, key, uploadId, List.of(1)), 1), randomBytes(SMALL_PART, 13));

        multipart(session, key)
                .queryParam("uploadId", uploadId)
                .when()
                .delete("/api/s3/object/multipart")
                .then()
                .statusCode(204);

        assertThat(objectExists(BUCKET, key)).isFalse();
        // The object never existing proves nothing on its own — an in-progress upload has no
        // visible object either. Completing the aborted uploadId is the real assertion: S3
        // answers NoSuchUpload, and since the object still doesn't exist that maps to 404.
        complete(session, key, uploadId, List.of(Map.of("partNumber", 1, "eTag", "\"a\"")))
                .then()
                .statusCode(404);
    }

    /** Firing abort twice must be harmless — the front end fires it from both an explicit cancel
     *  and beforeunload, which can race. */
    @Test
    void abort_firedTwice_isIdempotent() {
        String key = "e2e/double-abort.bin";
        String uploadId = createUpload(session, key);

        for (int attempt = 0; attempt < 2; attempt++) {
            multipart(session, key)
                    .queryParam("uploadId", uploadId)
                    .when()
                    .delete("/api/s3/object/multipart")
                    .then()
                    .statusCode(204);
        }
    }

    /** Every endpoint must scope the connection to the caller — a leak on any one of the four is a
     *  leak, so this covers all four rather than trusting the shared AuthService call. */
    @Test
    void everyMultipartEndpoint_withAnotherUsersConnection_is404() {
        Long otherUserId = seedUser("stranger-multipart@test.com");
        seedConnection(otherUserId, "stranger");
        Session stranger = login("stranger-multipart@test.com");
        String key = "e2e/not-yours.bin";

        multipart(stranger, key)
                .contentType(ContentType.JSON)
                .body(Map.of())
                .when()
                .post("/api/s3/object/multipart")
                .then()
                .statusCode(404);

        multipart(stranger, key)
                .queryParam("uploadId", "someone-elses-upload")
                .contentType(ContentType.JSON)
                .body(Map.of("partNumbers", List.of(1)))
                .when()
                .post("/api/s3/object/multipart/parts")
                .then()
                .statusCode(404);

        complete(stranger, key, "someone-elses-upload", List.of(Map.of("partNumber", 1, "eTag", "\"a\"")))
                .then()
                .statusCode(404);

        multipart(stranger, key)
                .queryParam("uploadId", "someone-elses-upload")
                .when()
                .delete("/api/s3/object/multipart")
                .then()
                .statusCode(404);

        multipart(stranger, key)
                .when()
                .get("/api/s3/object/multipart/uploads")
                .then()
                .statusCode(404);

        multipart(stranger, key)
                .queryParam("uploadId", "someone-elses-upload")
                .when()
                .get("/api/s3/object/multipart/uploads/parts")
                .then()
                .statusCode(404);
    }

    @Test
    void createWithAttributes_areReadableOnTheStoredObject() throws Exception {
        String key = "e2e/with-metadata.bin";
        String uploadId = multipart(session, key)
                .contentType(ContentType.JSON)
                .body(Map.of(
                        "contentType",
                        "text/plain",
                        "contentEncoding",
                        "gzip",
                        "contentLanguage",
                        "de-DE",
                        "cacheControl",
                        "max-age=3600",
                        "contentDisposition",
                        "attachment; filename=\"notes.txt\"",
                        "userMetadata",
                        Map.of("copied-from", "conn-a", "original-name", "Gr\u00fc\u00dfe \u65e5\u672c.mp4")))
                .when()
                .post("/api/s3/object/multipart")
                .then()
                .statusCode(200)
                .extract()
                .path("uploadId");

        String eTag =
                putPart(urlForPart(presignParts(session, key, uploadId, List.of(1)), 1), randomBytes(SMALL_PART, 23));
        complete(session, key, uploadId, List.of(Map.of("partNumber", 1, "eTag", eTag)))
                .then()
                .statusCode(200);

        as(session)
                .queryParam("connectionId", connectionId)
                .queryParam("bucket", BUCKET)
                .queryParam("key", key)
                .when()
                .get("/api/s3/object/metadata")
                .then()
                .statusCode(200)
                .body("userMetadata.find { it.key == 'copied-from' }.value", equalTo("conn-a"))
                .body(
                        "userMetadata.find { it.key == 'original-name' }.value",
                        equalTo("Gr\u00fc\u00dfe \u65e5\u672c.mp4"))
                .body("metadata.find { it.key == 'Content-Type' }.value", equalTo("text/plain"))
                .body("metadata.find { it.key == 'Content-Encoding' }.value", equalTo("gzip"))
                .body("metadata.find { it.key == 'Content-Language' }.value", equalTo("de-DE"))
                .body("metadata.find { it.key == 'Cache-Control' }.value", equalTo("max-age=3600"))
                .body(
                        "metadata.find { it.key == 'Content-Disposition' }.value",
                        equalTo("attachment; filename=\"notes.txt\""));
    }

    @Test
    void createWithAMetadataKeyThatIsNotAHeaderToken_is400() {
        multipart(session, "e2e/bad-metadata.bin")
                .contentType(ContentType.JSON)
                .body(Map.of(
                        "contentType", "application/octet-stream", "userMetadata", Map.of("copied from", "conn-a")))
                .when()
                .post("/api/s3/object/multipart")
                .then()
                .statusCode(400);
    }

    /** The window cap is validated before any call reaches the storage backend, so this needs no
     *  open upload — and opening one would strand an upload the suite never aborts, which
     *  freshBucket does not purge. */
    @Test
    void presignParts_beyondTheWindowCap_is400() {
        multipart(session, "e2e/cap.bin")
                .queryParam("uploadId", "no-upload-needed")
                .contentType(ContentType.JSON)
                .body(Map.of(
                        "partNumbers", IntStream.rangeClosed(1, 101).boxed().toList()))
                .when()
                .post("/api/s3/object/multipart/parts")
                .then()
                .statusCode(400);
    }

    // --- the Maintenance page's two GETs ---------------------------------------

    @Test
    void anOpenUpload_isListedWithItsStartTime() {
        String key = "e2e/unfinished.bin";
        String uploadId = createUpload(session, key);
        try {
            List<Map<String, Object>> uploads = as(session)
                    .queryParam("connectionId", connectionId)
                    .queryParam("bucket", BUCKET)
                    .when()
                    .get("/api/s3/object/multipart/uploads")
                    .then()
                    .statusCode(200)
                    .extract()
                    .jsonPath()
                    .getList("$");

            assertThat(uploads)
                    .filteredOn(upload -> uploadId.equals(upload.get("uploadId")))
                    .singleElement()
                    .satisfies(upload -> {
                        assertThat(upload.get("bucket")).isEqualTo(BUCKET);
                        assertThat(upload.get("key")).isEqualTo(key);
                        assertThat(Instant.parse((String) upload.get("initiated")))
                                .as("a parseable ISO instant, never null or empty from a real provider")
                                .isBefore(Instant.now().plusSeconds(60));
                    });
        } finally {
            abort(session, key, uploadId);
        }
    }

    @Test
    void onePartLanded_isMeasured() throws Exception {
        String key = "e2e/measured.bin";
        String uploadId = createUpload(session, key);
        try {
            List<Map<String, Object>> parts = presignParts(session, key, uploadId, List.of(1));
            putPart(urlForPart(parts, 1), randomBytes(SMALL_PART, 3));

            multipart(session, key)
                    .queryParam("uploadId", uploadId)
                    .when()
                    .get("/api/s3/object/multipart/uploads/parts")
                    .then()
                    .statusCode(200)
                    .body("partCount", equalTo(1))
                    .body("bytes", equalTo(SMALL_PART));
        } finally {
            abort(session, key, uploadId);
        }
    }

    /** 404 is reserved for "this backend has no such endpoint"; a provider condition must never
     *  read that way. */
    @Test
    void listingAMissingBucket_is400() {
        as(session)
                .queryParam("connectionId", connectionId)
                .queryParam("bucket", "no-such-bucket-e2e")
                .when()
                .get("/api/s3/object/multipart/uploads")
                .then()
                .statusCode(400)
                .body("s3ErrorCode", equalTo("NoSuchBucket"));
    }

    @Test
    void measuringAnUnknownUpload_is400() {
        multipart(session, "e2e/ghost.bin")
                .queryParam("uploadId", "no-such-upload")
                .when()
                .get("/api/s3/object/multipart/uploads/parts")
                .then()
                .statusCode(400)
                .body("s3ErrorCode", equalTo("NoSuchUpload"));
    }

    // --- helpers -------------------------------------------------------------

    /** The coordinates every multipart endpoint takes as query parameters. */
    private RequestSpecification multipart(Session as, String key) {
        return as(as).queryParam("connectionId", connectionId)
                .queryParam("bucket", BUCKET)
                .queryParam("key", key);
    }

    private String createUpload(Session as, String key) {
        return multipart(as, key)
                .contentType(ContentType.JSON)
                .body(Map.of("contentType", "application/octet-stream"))
                .when()
                .post("/api/s3/object/multipart")
                .then()
                .statusCode(200)
                .extract()
                .path("uploadId");
    }

    private void abort(Session as, String key, String uploadId) {
        multipart(as, key)
                .queryParam("uploadId", uploadId)
                .when()
                .delete("/api/s3/object/multipart")
                .then()
                .statusCode(204);
    }

    private List<Map<String, Object>> presignParts(Session as, String key, String uploadId, List<Integer> partNumbers) {
        return multipart(as, key)
                .queryParam("uploadId", uploadId)
                .contentType(ContentType.JSON)
                .body(Map.of("partNumbers", partNumbers))
                .when()
                .post("/api/s3/object/multipart/parts")
                .then()
                .statusCode(200)
                .extract()
                .path("parts");
    }

    private Response complete(Session as, String key, String uploadId, List<Map<String, Object>> parts) {
        return multipart(as, key)
                .queryParam("uploadId", uploadId)
                .contentType(ContentType.JSON)
                .body(Map.of("parts", parts))
                .when()
                .post("/api/s3/object/multipart/complete");
    }

    /** Selects a presigned part URL by its {@code partNumber} field rather than list position — a
     *  reordered response must not silently pass. */
    private static String urlForPart(List<Map<String, Object>> parts, int partNumber) {
        return parts.stream()
                .filter(p -> ((Number) p.get("partNumber")).intValue() == partNumber)
                .map(p -> (String) p.get("url"))
                .findFirst()
                .orElseThrow(() -> new AssertionError("no part " + partNumber + " in the response"));
    }

    private static byte[] randomBytes(int size, long seed) {
        byte[] bytes = new byte[size];
        new Random(seed).nextBytes(bytes);
        return bytes;
    }

    /** A plain HTTP PUT against the presigned URL — what a browser does, Content-Type included, since
     *  the signature covers only the host header. Returns the part's ETag. */
    private String putPart(String url, byte[] body) throws Exception {
        HttpResponse<Void> response = HTTP.send(
                HttpRequest.newBuilder(URI.create(url))
                        .header("Content-Type", "application/octet-stream")
                        .PUT(HttpRequest.BodyPublishers.ofByteArray(body))
                        .build(),
                HttpResponse.BodyHandlers.discarding());
        assertThat(response.statusCode()).isEqualTo(200);
        return response.headers().firstValue("ETag").orElseThrow();
    }
}
