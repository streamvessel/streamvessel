package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * A token holding Write and nothing else, over the transport against a real bucket: it uploads new
 * files and does nothing else. The bytes are read back with the admin client, which is the only way
 * to show a refused overwrite left the original in place.
 */
class McpWriteOnlyTokenE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-write-only-e2e";
    private static final FilePermissions WRITE_ONLY = FilePermissions.of(FilePermission.WRITE);

    private Long userId;
    private UUID connection;

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        userId = seedUser("mcp-write-only@example.com");
        connection = seedConnection(userId, "write-only-owned");
    }

    private McpSchema.CallToolResult callOnTheBucket(McpSyncClient client, String tool, Map<String, Object> extra) {
        Map<String, Object> arguments = new HashMap<>(extra);
        arguments.put("connectionId", connection.toString());
        arguments.put("bucket", BUCKET);
        return client.callTool(
                McpSchema.CallToolRequest.builder(tool).arguments(arguments).build());
    }

    @Test
    void writesANewFile() {
        try (McpSyncClient client = connect(mint(userId, WRITE_ONLY))) {
            client.initialize();

            McpSchema.CallToolResult written =
                    callOnTheBucket(client, "write_object", Map.of("key", "inbox/new.txt", "content", "hello"));

            assertThat(written.isError()).as(textOf(written)).isNotEqualTo(Boolean.TRUE);
        }
        assertThat(bodyOf(BUCKET, "inbox/new.txt")).isEqualTo("hello");
    }

    @Test
    void cannotOverwriteAndIsToldOnlyThatTheNameIsTaken() {
        put(BUCKET, "inbox/taken.txt", "PRECIOUS ORIGINAL");

        try (McpSyncClient client = connect(mint(userId, WRITE_ONLY))) {
            client.initialize();

            McpSchema.CallToolResult refused =
                    callOnTheBucket(client, "write_object", Map.of("key", "inbox/taken.txt", "content", "replacement"));
            assertThat(refused.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(refused)).contains("already has that name").doesNotContain("overwrite=true");

            McpSchema.CallToolResult forced = callOnTheBucket(
                    client,
                    "write_object",
                    Map.of("key", "inbox/taken.txt", "content", "replacement", "overwrite", true));
            assertThat(forced.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(forced)).contains("Replace and delete");
        }
        assertThat(bodyOf(BUCKET, "inbox/taken.txt")).isEqualTo("PRECIOUS ORIGINAL");
    }

    @Test
    void cannotListReadOrDelete() {
        put(BUCKET, "inbox/secret.txt", "not for this app");

        try (McpSyncClient client = connect(mint(userId, WRITE_ONLY))) {
            client.initialize();

            McpSchema.CallToolResult listed = callOnTheBucket(client, "list_objects", Map.of("prefix", "inbox/"));
            assertThat(listed.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(listed)).contains("List files").doesNotContain("secret.txt");

            McpSchema.CallToolResult read = callOnTheBucket(client, "read_object", Map.of("key", "inbox/secret.txt"));
            assertThat(read.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(read)).contains("Open files").doesNotContain("not for this app");

            McpSchema.CallToolResult deleted =
                    callOnTheBucket(client, "delete_object", Map.of("key", "inbox/secret.txt"));
            assertThat(deleted.isError()).isEqualTo(Boolean.TRUE);
        }
        assertThat(objectExists(BUCKET, "inbox/secret.txt")).isTrue();
    }

    /** Positive control: the same calls succeed for a token holding all four. */
    @Test
    void aTokenHoldingAllFourDoesWhatWriteOnlyCannot() {
        put(BUCKET, "inbox/taken.txt", "old");

        try (McpSyncClient client = connect(mint(userId, FilePermissions.ON_CURRENT_FILE))) {
            client.initialize();

            assertThat(callOnTheBucket(client, "list_objects", Map.of("prefix", "inbox/"))
                            .isError())
                    .isNotEqualTo(Boolean.TRUE);
            assertThat(callOnTheBucket(
                                    client,
                                    "write_object",
                                    Map.of("key", "inbox/taken.txt", "content", "new", "overwrite", true))
                            .isError())
                    .isNotEqualTo(Boolean.TRUE);
        }
        assertThat(bodyOf(BUCKET, "inbox/taken.txt")).isEqualTo("new");
    }

    /** list_connections reports what the token may do, so an agent need not learn it by being refused. */
    @Test
    void listConnectionsReportsWriteOnly() {
        try (McpSyncClient client = connect(mint(userId, WRITE_ONLY))) {
            client.initialize();

            McpSchema.CallToolResult listed = client.callTool(McpSchema.CallToolRequest.builder("list_connections")
                    .arguments(Map.of())
                    .build());

            assertThat(listed.isError()).isNotEqualTo(Boolean.TRUE);
            assertThat(jsonOf(listed).toString()).contains("\"allowed\":[\"WRITE\"]");
        }
    }
}
