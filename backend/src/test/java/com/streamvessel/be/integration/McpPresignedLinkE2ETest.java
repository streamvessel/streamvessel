package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.token.McpScope;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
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
import software.amazon.awssdk.services.s3.model.HeadObjectResponse;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * That a presigned link is signed for the verb the model will use. An assertion on the URL's shape
 * ({@code contains("X-Amz-Signature")}) is satisfied by a GET-signed URL, so presigning an upload
 * with {@code getPresignedLinkByKey} would ship undetected.
 *
 * <p>A live dereference cannot catch it either: SigV4 bakes the method into the signature and real
 * AWS 403s, but <strong>MiniStack does not enforce that</strong> — a PUT against a GET-signed URL
 * here returns 200 and writes the bytes. The one difference its leniency cannot hide is
 * {@code presignGet}'s {@code response-content-disposition} parameter, which
 * {@code presignPut} has nothing to set it from. Each test asserts that marker <em>and</em>
 * dereferences the link for real.
 */
class McpPresignedLinkE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-presigned-link-e2e";
    /** {@code presignGet}'s marker query parameter — absent from every {@code presignPut} URL. */
    private static final String GET_ONLY_MARKER = "response-content-disposition";

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final HttpClient HTTP = HttpClient.newHttpClient();

    @BeforeEach
    void seedBucket() {
        freshBucket(BUCKET);
    }

    @Test
    void anUploadLinkIsSignedForPutAndAcceptsARealPutThatLandsInTheBucket() throws Exception {
        Long userId = seedUser("mcp-presign-upload@example.com");
        UUID connection = seedConnection(userId, "presign-upload-owned");
        String token = mint(userId, McpScope.WRITE);

        String url;
        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("create_upload_link")
                    .arguments(Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", "uploaded.txt"))
                    .build());

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
            url = MAPPER.readTree(textOf(result)).path("url").asString();
        }
        assertThat(url)
                .as("swapping in the GET-signing call is invisible to a live dereference on this "
                        + "backend (see class javadoc) but not to the URL's own shape — only a GET "
                        + "presign sets " + GET_ONLY_MARKER)
                .doesNotContain(GET_ONLY_MARKER);
        assertThat(objectExists(BUCKET, "uploaded.txt"))
                .as("nothing has been written yet — the link has not been used")
                .isFalse();

        HttpResponse<Void> put = HTTP.send(
                HttpRequest.newBuilder(URI.create(url))
                        .PUT(HttpRequest.BodyPublishers.ofString("uploaded via presigned link"))
                        .build(),
                HttpResponse.BodyHandlers.discarding());

        assertThat(put.statusCode()).isEqualTo(200);
        assertThat(objectExists(BUCKET, "uploaded.txt")).isTrue();
        assertThat(bodyOf(BUCKET, "uploaded.txt")).isEqualTo("uploaded via presigned link");
    }

    /**
     * The headers the tool hands back are what put the type and metadata on the object. This backend
     * does not check them against the signature (see class javadoc); that half is
     * V2StorageGatewayConditionalPresignTest's.
     */
    @Test
    void anUploadLinkStoresTheContentTypeAndMetadataItWasAskedForWhenItsHeadersAreSent() throws Exception {
        Long userId = seedUser("mcp-presign-upload-attributes@example.com");
        UUID connection = seedConnection(userId, "presign-upload-attributes-owned");
        String token = mint(userId, McpScope.WRITE);

        JsonNode link;
        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("create_upload_link")
                    .arguments(Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "key",
                            "typed.json",
                            "contentType",
                            "application/json",
                            "userMetadata",
                            Map.of("stage", "final")))
                    .build());

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
            link = MAPPER.readTree(textOf(result));
        }

        HttpRequest.Builder request = HttpRequest.newBuilder(
                        URI.create(link.path("url").asString()))
                .PUT(HttpRequest.BodyPublishers.ofString("{}"));
        link.path("headers")
                .properties()
                .forEach(header ->
                        request.header(header.getKey(), header.getValue().asString()));
        HttpResponse<Void> put = HTTP.send(request.build(), HttpResponse.BodyHandlers.discarding());

        assertThat(put.statusCode()).isEqualTo(200);
        HeadObjectResponse head = adminS3().headObject(b -> b.bucket(BUCKET).key("typed.json"));
        assertThat(head.contentType()).isEqualTo("application/json");
        assertThat(head.metadata()).containsEntry("stage", "final");
    }

    @Test
    void aDownloadLinkIsSignedForGetAndServesTheObjectsRealBytes() throws Exception {
        Long userId = seedUser("mcp-presign-download@example.com");
        UUID connection = seedConnection(userId, "presign-download-owned");
        put(BUCKET, "downloaded.txt", "download me via presigned link");
        String token = mint(userId, McpScope.READ);

        String url;
        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("create_download_link")
                    .arguments(Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", "downloaded.txt"))
                    .build());

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
            url = MAPPER.readTree(textOf(result)).path("url").asString();
        }
        assertThat(url)
                .as("only a GET presign sets " + GET_ONLY_MARKER + " — its absence is what an "
                        + "upload-signed URL swapped in here would look like")
                .contains(GET_ONLY_MARKER);

        HttpResponse<String> get = HTTP.send(
                HttpRequest.newBuilder(URI.create(url)).GET().build(),
                HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));

        assertThat(get.statusCode()).isEqualTo(200);
        assertThat(get.body()).isEqualTo("download me via presigned link");
    }

    @Test
    void batchDownloadLinksServeEachObjectsOwnBytes() throws Exception {
        Long userId = seedUser("mcp-presign-download-batch@example.com");
        UUID connection = seedConnection(userId, "presign-download-batch");
        put(BUCKET, "batch/one.txt", "first");
        put(BUCKET, "batch/two.txt", "second");
        String token = mint(userId, McpScope.READ);

        JsonNode links;
        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("create_download_links")
                    .arguments(Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "keys",
                            List.of("batch/one.txt", "batch/two.txt")))
                    .build());

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
            links = MAPPER.readTree(textOf(result)).path("links");
        }
        assertThat(links.size()).isEqualTo(2);
        Map<String, String> expected = Map.of("batch/one.txt", "first", "batch/two.txt", "second");
        for (JsonNode entry : links) {
            String url = entry.path("url").asString();
            assertThat(url).contains(GET_ONLY_MARKER);
            HttpResponse<String> get = HTTP.send(
                    HttpRequest.newBuilder(URI.create(url)).GET().build(),
                    HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            assertThat(get.statusCode()).isEqualTo(200);
            assertThat(get.body()).isEqualTo(expected.get(entry.path("key").asString()));
        }
    }
}
