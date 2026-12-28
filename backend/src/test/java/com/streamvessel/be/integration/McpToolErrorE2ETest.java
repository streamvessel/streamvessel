package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.token.McpScope;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * What the <em>model</em> reads, which only the transport can settle: Spring AI builds the
 * tool-error text from the ROOT cause, so an assertion on {@code McpToolException#getMessage()}
 * passes on a message the client never sees. These assert the delivered
 * {@link McpSchema.CallToolResult} text instead.
 */
class McpToolErrorE2ETest extends AbstractMcpToolE2ETest {

    @Test
    void aStorageFailureReachesTheModelAsTheProviderCodeWithoutTheSdkNoise() {
        Long userId = seedUser("mcp-error@example.com");
        UUID connection = seedConnection(userId, "error-owned");
        String minted = mint(userId, McpScope.FULL);

        String text;
        try (McpSyncClient client = connect(minted)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("list_objects")
                    .arguments(Map.of(
                            "connectionId", connection.toString(), "bucket", "no-such-bucket-mcp-tool-error-e2e"))
                    .build());

            assertThat(result.isError()).isEqualTo(Boolean.TRUE);
            text = textOf(result);
        }

        assertThat(text).as("the actionable half — the canonical error code").contains("NoSuchBucket");
        assertThat(text)
                .as("the SDK's own message, which the mapping exists to replace")
                .doesNotContain("Request ID")
                .doesNotContain("Extended Request ID")
                .doesNotContain("SDK Attempt Count")
                .doesNotContain("Service: S3");
    }

    /** The CLIENT branch — no service response at all, unlike {@code NoSuchBucket} above — must
     *  strip the same SDK noise, "(SDK Attempt Count: 4)" tail included. */
    @Test
    void aClientFailureReachesTheModelWithoutTheSdkNoise() {
        Long userId = seedUser("mcp-error-client@example.com");
        UUID connection = seedUnreachableConnection(userId, "unreachable");
        String minted = mint(userId, McpScope.FULL);

        String text;
        try (McpSyncClient client = connect(minted)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("list_objects")
                    .arguments(Map.of("connectionId", connection.toString(), "bucket", "whatever"))
                    .build());

            assertThat(result.isError()).isEqualTo(Boolean.TRUE);
            text = textOf(result);
        }

        assertThat(text)
                .as("a short, actionable message rather than the raw SdkClientException text")
                .contains("Storage endpoint could not be reached for this connection.");
        assertThat(text)
                .as("the SDK's own message, which the mapping exists to replace")
                .doesNotContain("SDK Attempt Count")
                .doesNotContain("Connection refused")
                .doesNotContain("127.0.0.1");
    }

    /** The model gets the reason and nothing else — notably not {@code ResponseStatusException}'s
     *  own {@code 404 NOT_FOUND "..."} rendering, which a cause-carrying tool error delivers. */
    @Test
    void anUnknownConnectionReachesTheModelAsAPlainNotFound() {
        Long userId = seedUser("mcp-error-unknown@example.com");
        String minted = mint(userId, McpScope.FULL);

        String text;
        try (McpSyncClient client = connect(minted)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("list_objects")
                    .arguments(Map.of("connectionId", UUID.randomUUID().toString(), "bucket", "whatever"))
                    .build());

            assertThat(result.isError()).isEqualTo(Boolean.TRUE);
            text = textOf(result);
        }

        assertThat(text).contains("S3 connection not found");
        assertThat(text).doesNotContain("404").doesNotContain("NOT_FOUND");
    }

    /** The multi-tenant boundary: the SAME connection id under its owner's token and a stranger's.
     *  The stranger holds FULL scope, so nothing but ownership can be what refuses it. */
    @Test
    void anotherUsersConnectionIsAsInvisibleAsOneThatDoesNotExist() {
        Long owner = seedUser("mcp-tenant-owner@example.com");
        freshBucket("mcp-tenant-bucket");
        UUID connection = seedConnection(owner, "tenant-owned");
        Long stranger = seedUser("mcp-tenant-stranger@example.com");

        String strangersToken = mint(stranger, McpScope.FULL);
        try (McpSyncClient client = connect(strangersToken)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(listObjects(connection));

            assertThat(result.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(result)).contains("S3 connection not found");
            assertThat(textOf(result))
                    .as("a cross-tenant miss must not confirm the connection exists")
                    .doesNotContain("tenant-owned");
        }

        String ownersToken = mint(owner, McpScope.READ);
        try (McpSyncClient client = connect(ownersToken)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(listObjects(connection));

            assertThat(result.isError())
                    .as("positive control: the identical call succeeds for the connection's owner")
                    .isNotEqualTo(Boolean.TRUE);
        }
    }

    private static McpSchema.CallToolRequest listObjects(UUID connection) {
        return McpSchema.CallToolRequest.builder("list_objects")
                .arguments(Map.of("connectionId", connection.toString(), "bucket", "mcp-tenant-bucket"))
                .build();
    }

    /** Positive control: the failures above are real, not a blanket rejection of
     *  {@code list_objects}. */
    @Test
    void theSameCallShapeSucceedsAgainstARealBucket() {
        Long userId = seedUser("mcp-error-control@example.com");
        UUID connection = seedConnection(userId, "control-owned");
        freshBucket("mcp-error-control-bucket");
        String minted = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(minted)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("list_objects")
                    .arguments(Map.of("connectionId", connection.toString(), "bucket", "mcp-error-control-bucket"))
                    .build());

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
            assertThat(textOf(result)).contains("objects");
        }
    }

    /**
     * Port 1 is closed on every machine, so the connect fails rather than timing out — a real TCP
     * refusal, not a mock, so the SDK produces its own message. {@code corsAllowed(false)} keeps
     * creation from dialling out, so the endpoint only bites on the tool call under test.
     */
    private UUID seedUnreachableConnection(Long userId, String name) {
        return seedConnectionWith(userId, name, "http://127.0.0.1:1");
    }
}
