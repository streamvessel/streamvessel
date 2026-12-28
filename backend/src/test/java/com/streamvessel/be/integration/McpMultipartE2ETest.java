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
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

/**
 * The whole multipart round trip against a real backend. The unit tier covers the refusals; only
 * here can the two things that actually matter be shown — that a list of part records survives the
 * tool schema, and that parts uploaded straight to the provider assemble into one object.
 */
class McpMultipartE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-multipart-e2e";
    /**
     * Just past 5 MiB: S3 refuses any part but the last below that, and MiniStack enforces it the
     * same way. The last part is exempt, so it stays a few bytes.
     */
    private static final String FIRST_PART = "first-".repeat(5 * 1024 * 1024 / "first-".length() + 1);

    private static final HttpClient HTTP = HttpClient.newHttpClient();

    @BeforeEach
    void seedBucket() {
        freshBucket(BUCKET);
    }

    @Test
    void partsUploadedToTheirPresignedUrlsAssembleIntoOneObject() {
        Long userId = seedUser("mcp-multipart@example.com");
        UUID connection = seedConnection(userId, "multipart-owned");
        String token = mint(userId, McpScope.WRITE);
        String last = "tail";

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            String uploadId = jsonOf(call(
                            client,
                            "start_multipart_upload",
                            Map.of(
                                    "connectionId",
                                    connection.toString(),
                                    "bucket",
                                    BUCKET,
                                    "key",
                                    "big.bin",
                                    "contentType",
                                    "application/octet-stream")))
                    .path("uploadId")
                    .asString();
            assertThat(uploadId).isNotBlank();
            assertThat(objectExists(BUCKET, "big.bin"))
                    .as("nothing is at the key until the upload completes")
                    .isFalse();

            JsonNode presigned = jsonOf(call(
                    client,
                    "presign_upload_parts",
                    Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "key",
                            "big.bin",
                            "uploadId",
                            uploadId,
                            "partNumbers",
                            List.of(1, 2))));
            assertThat(presigned.path("expiresInMinutes").asInt()).isEqualTo(15);

            List<Map<String, Object>> uploaded = new ArrayList<>();
            uploaded.add(put(presigned, 0, FIRST_PART));
            uploaded.add(put(presigned, 1, last));

            McpSchema.CallToolResult completed = call(
                    client,
                    "complete_multipart_upload",
                    Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "key",
                            "big.bin",
                            "uploadId",
                            uploadId,
                            "parts",
                            uploaded));
            assertThat(completed.isError()).isNotEqualTo(Boolean.TRUE);
        }

        assertThat(bodyOf(BUCKET, "big.bin"))
                .as("both parts, in order, as one object")
                .isEqualTo(FIRST_PART + last);
    }

    /**
     * Completing twice is the deterministic form of a lost response. Only an end-to-end run proves
     * the backend computes the ETag the way {@code MultipartETag} does.
     */
    @Test
    void completingTwiceSalvagesTheSecondCallAgainstTheObjectTheFirstOneMade() {
        Long userId = seedUser("mcp-multipart-salvage@example.com");
        UUID connection = seedConnection(userId, "multipart-salvage-owned");
        String token = mint(userId, McpScope.WRITE);
        String body = "salvage me";

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            String uploadId = jsonOf(call(
                            client,
                            "start_multipart_upload",
                            Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", "twice.bin")))
                    .path("uploadId")
                    .asString();
            JsonNode presigned = jsonOf(call(
                    client,
                    "presign_upload_parts",
                    Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "key",
                            "twice.bin",
                            "uploadId",
                            uploadId,
                            "partNumbers",
                            List.of(1))));
            Map<String, Object> part = put(presigned, 0, body);
            Map<String, Object> complete = Map.of(
                    "connectionId",
                    connection.toString(),
                    "bucket",
                    BUCKET,
                    "key",
                    "twice.bin",
                    "uploadId",
                    uploadId,
                    "parts",
                    List.of(part));

            assertThat(call(client, "complete_multipart_upload", complete).isError())
                    .isNotEqualTo(Boolean.TRUE);

            McpSchema.CallToolResult again = call(client, "complete_multipart_upload", complete);

            assertThat(again.isError())
                    .as("the provider's own ETag has to match what MultipartETag computes, or a "
                            + "genuine lost-response retry fails")
                    .isNotEqualTo(Boolean.TRUE);
            assertThat(jsonOf(again).path("size").asLong()).isEqualTo(body.length());
        }

        assertThat(bodyOf(BUCKET, "twice.bin")).isEqualTo(body);
    }

    /** A just-started upload is exactly the case the 24-hour margin protects; the flag is how the
     *  caller says it has shown the user. */
    @Test
    void aFreshUploadIsRefusedAsRecentUntilIncludeRecentThenDiscarded() {
        Long userId = seedUser("mcp-multipart-batch@example.com");
        UUID connection = seedConnection(userId, "multipart-batch-owned");
        String token = mint(userId, McpScope.WRITE);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            String uploadId = jsonOf(call(
                            client,
                            "start_multipart_upload",
                            Map.of(
                                    "connectionId",
                                    connection.toString(),
                                    "bucket",
                                    BUCKET,
                                    "key",
                                    "batch/stale.bin",
                                    "contentType",
                                    "application/octet-stream")))
                    .path("uploadId")
                    .asString();
            List<Map<String, String>> entries = List.of(Map.of("key", "batch/stale.bin", "uploadId", uploadId));

            JsonNode refused = jsonOf(call(
                    client,
                    "abort_unfinished_uploads",
                    Map.of("connectionId", connection.toString(), "bucket", BUCKET, "uploads", entries)));
            assertThat(refused.path("refused").asInt()).isEqualTo(1);
            JsonNode firstOutcome = refused.path("outcomes").get(0);
            assertThat(firstOutcome.path("reason").asString()).isEqualTo("recent");

            JsonNode aborted = jsonOf(call(
                    client,
                    "abort_unfinished_uploads",
                    Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "uploads",
                            entries,
                            "includeRecent",
                            true)));
            assertThat(aborted.path("aborted").asInt()).isEqualTo(1);

            JsonNode listed = jsonOf(call(
                    client,
                    "list_multipart_uploads",
                    Map.of("connectionId", connection.toString(), "bucket", BUCKET, "prefix", "batch/")));
            assertThat(listed.path("uploads"))
                    .as("the upload includeRecent discarded is really gone, not merely reported gone")
                    .isEmpty();
        }
    }

    /**
     * The parts are billed until something removes them. That the object never appears proves
     * nothing — an upload in progress has no visible object either — so the assertion is that the
     * uploadId is gone afterwards: completing it answers NoSuchUpload, and a second abort says it
     * found nothing.
     */
    @Test
    void anAbandonedUploadIsReallyDiscardedRatherThanMerelyReported() {
        Long userId = seedUser("mcp-multipart-abort@example.com");
        UUID connection = seedConnection(userId, "multipart-abort-owned");
        String token = mint(userId, McpScope.WRITE);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            String uploadId = jsonOf(call(
                            client,
                            "start_multipart_upload",
                            Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", "gave-up.bin")))
                    .path("uploadId")
                    .asString();
            JsonNode presigned = jsonOf(call(
                    client,
                    "presign_upload_parts",
                    Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "key",
                            "gave-up.bin",
                            "uploadId",
                            uploadId,
                            "partNumbers",
                            List.of(1))));
            Map<String, Object> part = put(presigned, 0, "some bytes");

            McpSchema.CallToolResult aborted = call(
                    client,
                    "abort_multipart_upload",
                    Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "key",
                            "gave-up.bin",
                            "uploadId",
                            uploadId));
            assertThat(aborted.isError()).isNotEqualTo(Boolean.TRUE);
            assertThat(textOf(aborted)).contains("Nothing was written");

            McpSchema.CallToolResult completedAfterAbort = call(
                    client,
                    "complete_multipart_upload",
                    Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "key",
                            "gave-up.bin",
                            "uploadId",
                            uploadId,
                            "parts",
                            List.of(part)));
            assertThat(completedAfterAbort.isError())
                    .as("the parts are really gone, not merely reported as gone")
                    .isEqualTo(Boolean.TRUE);
        }

        assertThat(objectExists(BUCKET, "gave-up.bin")).isFalse();
    }

    /** Reported, not swallowed: told "discarded" for an upload it never found, a caller stops
     *  looking while the real one keeps billing. */
    @Test
    void abortingAnUploadThatIsNotThereSaysSoRatherThanClaimingSuccess() {
        Long userId = seedUser("mcp-multipart-ghost@example.com");
        UUID connection = seedConnection(userId, "multipart-ghost-owned");
        String token = mint(userId, McpScope.WRITE);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult refused = call(
                    client,
                    "abort_multipart_upload",
                    Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "key",
                            "never.bin",
                            "uploadId",
                            "no-such-upload-id"));

            assertThat(refused.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(refused)).contains("nothing was discarded");
        }
    }

    /** The id the listing hands back has to be the one that aborts the upload. */
    @Test
    void anUploadWhoseIdWasLostCanBeFoundAndThenDiscarded() {
        Long userId = seedUser("mcp-multipart-recover@example.com");
        UUID connection = seedConnection(userId, "multipart-recover-owned");
        String token = mint(userId, McpScope.WRITE);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            call(
                    client,
                    "start_multipart_upload",
                    Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", "lost/one.bin"));
            call(
                    client,
                    "start_multipart_upload",
                    Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", "elsewhere/two.bin"));

            JsonNode listed = jsonOf(call(
                    client,
                    "list_multipart_uploads",
                    Map.of("connectionId", connection.toString(), "bucket", BUCKET, "prefix", "lost/")));

            assertThat(listed.path("uploads")).hasSize(1);
            JsonNode found = listed.path("uploads").get(0);
            assertThat(found.path("key").asString()).isEqualTo("lost/one.bin");
            assertThat(listed.path("note").asString()).contains("billed");

            McpSchema.CallToolResult aborted = call(
                    client,
                    "abort_multipart_upload",
                    Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "key",
                            "lost/one.bin",
                            "uploadId",
                            found.path("uploadId").asString()));
            assertThat(aborted.isError()).isNotEqualTo(Boolean.TRUE);

            assertThat(jsonOf(call(
                                    client,
                                    "list_multipart_uploads",
                                    Map.of("connectionId", connection.toString(), "bucket", BUCKET, "prefix", "lost/")))
                            .path("uploads"))
                    .as("the id it handed back is the one that discards it")
                    .isEmpty();
        }
    }

    /** PUTs one part's bytes straight to the provider, as the caller of these tools would. */
    private static Map<String, Object> put(JsonNode presigned, int index, String body) {
        JsonNode part = presigned.path("parts").get(index);
        try {
            HttpResponse<Void> response = HTTP.send(
                    HttpRequest.newBuilder()
                            .uri(URI.create(part.path("url").asString()))
                            .PUT(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8))
                            .build(),
                    HttpResponse.BodyHandlers.discarding());
            assertThat(response.statusCode()).isEqualTo(200);
            return Map.of(
                    "partNumber",
                    part.path("partNumber").asInt(),
                    "eTag",
                    response.headers().firstValue("ETag").orElseThrow());
        } catch (Exception e) {
            throw new AssertionError(e);
        }
    }
}
