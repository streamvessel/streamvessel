package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.token.McpScope;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * {@code list_buckets} over the wire, asserting on the bucket names it returns. Every other
 * occurrence in the suite is a substring assertion on some other tool's refusal message, which
 * emptying this tool's body leaves green.
 */
class McpConnectionToolsE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-connection-tools-e2e";

    @Test
    void listBucketsReturnsTheScopedConnectionsOneBucketOverTheWire() {
        freshBucket(BUCKET);
        Long userId = seedUser("mcp-list-buckets@example.com");
        UUID connection = seedScopedConnection(userId, "list-buckets-owned", BUCKET);
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("list_buckets")
                    .arguments(Map.of("connectionId", connection.toString()))
                    .build());

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
            assertThat(textOf(result)).contains(BUCKET);
        }
    }

    /** An unscoped connection answers from a live listing rather than an empty answer — the same
     *  fallback the write tools depend on. */
    @Test
    void listBucketsFallsBackToALiveListingForAnUnscopedConnection() {
        freshBucket(BUCKET);
        Long userId = seedUser("mcp-list-buckets-unrestricted@example.com");
        UUID connection = seedConnection(userId, "list-buckets-unrestricted");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("list_buckets")
                    .arguments(Map.of("connectionId", connection.toString()))
                    .build());

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
            assertThat(textOf(result)).contains(BUCKET);
        }
    }
}
