package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import io.restassured.http.ContentType;
import java.net.URI;
import java.net.URLDecoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.util.UriComponentsBuilder;
import software.amazon.awssdk.services.s3.model.HeadObjectResponse;

class UploadLinkE2ETest extends AbstractS3E2ETest {

    private static final String BUCKET = "upload-link-e2e-bucket";
    private static final HttpClient HTTP = HttpClient.newHttpClient();

    private Session session;
    private UUID connectionId;

    @BeforeEach
    void setUp() {
        freshBucket(BUCKET);
        Long userId = seedUser("upload-link-e2e@test.com");
        connectionId = seedConnection(userId, "upload-link-e2e");
        session = login("upload-link-e2e@test.com");
    }

    @Test
    void aPutWithTheAnsweredHeadersStoresTheBytesAndTheAttributes() throws Exception {
        String key = "e2e/notes.txt";
        byte[] payload = "seventy-six bytes, more or less".getBytes(StandardCharsets.UTF_8);

        Map<String, Object> link = uploadLink(
                key,
                Map.of(
                        "contentType", "text/plain",
                        "contentLanguage", "en",
                        "cacheControl", "max-age=60",
                        "userMetadata", Map.of("owner", "ada")));
        @SuppressWarnings("unchecked")
        Map<String, String> headers = (Map<String, String>) link.get("headers");
        // The owner's own connection.
        assertThat(link.get("permission")).isEqualTo("FULL");

        HttpRequest.Builder put = HttpRequest.newBuilder(URI.create((String) link.get("url")))
                .PUT(HttpRequest.BodyPublishers.ofByteArray(payload));
        headers.forEach(put::header);
        assertThat(HTTP.send(put.build(), HttpResponse.BodyHandlers.discarding())
                        .statusCode())
                .isEqualTo(200);

        assertThat(readObject(BUCKET, key)).isEqualTo(payload);
        HeadObjectResponse head =
                adminS3().headObject(request -> request.bucket(BUCKET).key(key));
        assertThat(head.contentType()).isEqualTo("text/plain");
        assertThat(head.contentLanguage()).isEqualTo("en");
        assertThat(head.cacheControl()).isEqualTo("max-age=60");
        assertThat(head.metadata()).containsEntry("owner", "ada");
    }

    /**
     * S3 refuses a PUT that leaves a signed header out; MiniStack does not check, as
     * McpPresignedLinkE2ETest notes. So this pins what makes S3 refuse it: every attribute header
     * is in the link's signature, and the answer names each one the uploader has to send.
     */
    @Test
    void theLinkSignsEveryHeaderItAnswers() {
        Map<String, Object> link = uploadLink(
                "e2e/signed.txt",
                Map.of(
                        "contentType",
                        "text/plain",
                        "cacheControl",
                        "no-cache",
                        "userMetadata",
                        Map.of("owner", "ada")));

        @SuppressWarnings("unchecked")
        Map<String, String> headers = (Map<String, String>) link.get("headers");
        String signed = URLDecoder.decode(
                UriComponentsBuilder.fromUriString((String) link.get("url"))
                        .build()
                        .getQueryParams()
                        .getFirst("X-Amz-SignedHeaders"),
                StandardCharsets.UTF_8);

        assertThat(signed).isEqualTo("cache-control;content-type;host;x-amz-meta-owner");
        assertThat(headers.keySet())
                .map(name -> name.toLowerCase(Locale.ROOT))
                .containsExactlyInAnyOrder("cache-control", "content-type", "x-amz-meta-owner");
    }

    @Test
    void aHeaderValueASignatureCannotCarryIsA400() {
        as(session)
                .queryParam("connectionId", connectionId)
                .queryParam("bucket", BUCKET)
                .queryParam("key", "e2e/x.txt")
                .contentType(ContentType.JSON)
                .body(Map.of("cacheControl", "max-age=60, é"))
                .when()
                .post("/api/s3/object/upload-link")
                .then()
                .statusCode(400);
    }

    private Map<String, Object> uploadLink(String key, Map<String, Object> attributes) {
        return as(session)
                .queryParam("connectionId", connectionId)
                .queryParam("bucket", BUCKET)
                .queryParam("key", key)
                .contentType(ContentType.JSON)
                .body(attributes)
                .when()
                .post("/api/s3/object/upload-link")
                .then()
                .statusCode(200)
                .extract()
                .as(Map.class);
    }
}
