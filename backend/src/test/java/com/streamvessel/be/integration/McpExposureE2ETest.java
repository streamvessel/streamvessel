package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.token.McpScope;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.sync.RequestBody;
import tools.jackson.databind.JsonNode;

/**
 * {@code check_bucket_exposure} over the real MCP transport. MiniStack enforces neither request
 * signing nor bucket policy (same caveat {@code BucketExposureE2ETest} carries for the REST
 * endpoint), so a bucket that refuses a probe is not producible here — that mapping is
 * {@code BucketExposureServiceTest}'s, against the fake probe seam. This tier covers routing, the
 * tool schema and ownership, the two things the REST tier cannot show.
 */
class McpExposureE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-exposure-e2e-bucket";
    private static final List<String> VERDICTS = List.of("public", "private", "unknown");

    @BeforeEach
    void seedBucket() {
        freshBucket(BUCKET);
    }

    @Test
    void aBucketThatAnswers_returnsTheExposureShapeAndANote() {
        String key = "e2e/probed.txt";
        adminS3().putObject(b -> b.bucket(BUCKET).key(key), RequestBody.fromString("hello"));
        Long userId = seedUser("mcp-exposure@example.com");
        UUID connection = seedConnection(userId, "exposure-owned");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            JsonNode result = jsonOf(call(client, connection, BUCKET));

            assertThat(result.path("bucket").asString()).isEqualTo(BUCKET);
            assertThat(result.path("listing").asString()).isIn(VERDICTS);
            assertThat(result.path("objects").asString()).isIn(VERDICTS);
            // One object on the bucket, so key selection has nothing else to pick.
            assertThat(result.path("probedKey").asString()).isEqualTo(key);
            assertThat(result.path("checkedAt").asString()).isNotBlank();
            assertThat(result.path("note").asString()).isNotBlank();
        }
    }

    /**
     * A token granted one prefix of the bucket is told about a key inside that prefix, never one
     * outside it. Listings come back in key order and both objects have a positive size, so
     * {@code outside/first.txt} is what key selection picks for a whole-bucket caller — and what
     * this tool reported for a {@code team/} token too, before the token's grant reached key
     * selection.
     */
    @Test
    void aTokenGrantedOnePrefix_isToldOnlyAboutAKeyInsideIt() {
        put(BUCKET, "outside/first.txt", "not yours to name");
        put(BUCKET, "team/probed.txt", "hello");
        Long userId = seedUser("mcp-exposure-prefix@example.com");
        UUID connection = seedConnection(userId, "exposure-prefix-scoped");
        String token =
                mintScoped(userId, McpScope.READ.filePermissions(), McpTestAccess.scope(connection, BUCKET, "team/"));

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            JsonNode result = jsonOf(call(client, connection, BUCKET));

            assertThat(result.path("probedKey").asString()).isEqualTo("team/probed.txt");
        }
    }

    /**
     * Owner-only: a share is not the caller's connection to probe, and must not be
     * distinguishable from an id that was never valid — matching {@code
     * BucketExposureE2ETest#aConnectionTheCallerDoesNotOwn_answersTheSameNotFoundAWrongIdDoes}
     * for the REST endpoint.
     */
    @Test
    void aConnectionTheCallerDoesNotOwn_answersTheSameNotFoundAWrongIdDoes() {
        Long ownerId = seedUser("mcp-exposure-owner@example.com");
        UUID ownedConnection = seedConnection(ownerId, "exposure-owner-owned");
        Long strangerId = seedUser("mcp-exposure-stranger@example.com");
        String strangerToken = mint(strangerId, McpScope.READ);

        try (McpSyncClient client = connect(strangerToken)) {
            client.initialize();

            McpSchema.CallToolResult onSomeoneElsesConnection = call(client, ownedConnection, BUCKET);
            assertThat(onSomeoneElsesConnection.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(onSomeoneElsesConnection)).contains("S3 connection not found");

            McpSchema.CallToolResult onAConnectionThatNeverExisted = call(client, UUID.randomUUID(), BUCKET);
            assertThat(onAConnectionThatNeverExisted.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(onAConnectionThatNeverExisted)).contains("S3 connection not found");
        }
    }

    /** A read tool: the lowest scope tier is enough, unlike a write or delete tool. */
    @Test
    void aReadScopedTokenReachesIt() {
        Long userId = seedUser("mcp-exposure-read@example.com");
        UUID connection = seedConnection(userId, "exposure-read-scoped");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult result = call(client, connection, BUCKET);

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
        }
    }

    private static McpSchema.CallToolResult call(McpSyncClient client, UUID connectionId, String bucket) {
        return client.callTool(McpSchema.CallToolRequest.builder("check_bucket_exposure")
                .arguments(Map.of("connectionId", connectionId.toString(), "bucket", bucket))
                .build());
    }
}
