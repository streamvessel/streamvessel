package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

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
import tools.jackson.databind.ObjectMapper;

/**
 * The {@code get_object_metadata} tool <em>method</em>, rather than the static
 * {@code McpObjectTools#toMetadata} mapper every other test calls directly — so the scope gate,
 * the connection resolution and the {@code McpStorageErrors.mapped} wrapping are all executed.
 */
class McpObjectMetadataE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-object-metadata-e2e";
    private static final ObjectMapper MAPPER = new ObjectMapper();

    @BeforeEach
    void seedBucket() {
        freshBucket(BUCKET);
    }

    @Test
    void getObjectMetadataReturnsTheRealSizeContentTypeAndUserMetadataOverTheWire() {
        String body = "a,b,c\n1,2,3\n";
        adminS3()
                .putObject(
                        b -> b.bucket(BUCKET)
                                .key("report.csv")
                                .contentType("text/csv")
                                .metadata(Map.of("owner", "alex")),
                        RequestBody.fromString(body));

        Long userId = seedUser("mcp-object-metadata@example.com");
        UUID connection = seedConnection(userId, "object-metadata-owned");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("get_object_metadata")
                    .arguments(Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", "report.csv"))
                    .build());

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
            JsonNode metadata = MAPPER.readTree(textOf(result));
            assertThat(metadata.path("key").asString()).isEqualTo("report.csv");
            assertThat(metadata.path("size").asLong()).isEqualTo(body.length());
            assertThat(metadata.path("contentType").asString()).isEqualTo("text/csv");
            assertThat(metadata.path("userMetadata").path("owner").asString()).isEqualTo("alex");
            assertThat(metadata.path("exists").asBoolean()).isTrue();
            assertThat(metadata.path("isFolder").asBoolean()).isFalse();
            assertThat(metadata.path("etag").asString()).isNotBlank();
            // The owner may do everything, but this token holds only List and Open.
            assertThat(metadata.path("allowed").toString()).isEqualTo("[\"LIST\",\"OPEN\"]");
        }
    }

    /**
     * The whole point of the merge, over the real transport: a map and a list argument survive the
     * JSON schema, the named entries change, and the object's {@code Content-Type} is still there
     * afterwards — the self-copy behind this drops every system header it is not handed.
     */
    @Test
    void setObjectMetadataMergesTheNamedEntriesAndKeepsTheObjectsContentType() {
        adminS3()
                .putObject(
                        b -> b.bucket(BUCKET)
                                .key("draft.csv")
                                .contentType("text/csv")
                                .metadata(Map.of("owner", "alex", "stage", "draft")),
                        RequestBody.fromString("a,b\n1,2\n"));

        Long userId = seedUser("mcp-set-metadata@example.com");
        UUID connection = seedConnection(userId, "set-metadata-owned");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("set_object_metadata")
                    .arguments(Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "key",
                            "draft.csv",
                            "set",
                            Map.of("Stage", "final", "reviewer", "sam"),
                            "remove",
                            List.of("owner")))
                    .build());

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
            JsonNode metadata = jsonOf(result);
            assertThat(metadata.path("contentType").asString()).isEqualTo("text/csv");
            JsonNode user = metadata.path("userMetadata");
            // 'Stage' landed on the stored 'stage' rather than beside it.
            assertThat(user.path("stage").asString()).isEqualTo("final");
            assertThat(user.path("reviewer").asString()).isEqualTo("sam");
            assertThat(user.has("owner")).isFalse();
        }
    }

    @Test
    void setObjectMetadataNeedsMoreThanAReadToken() {
        put(BUCKET, "read-only.csv", "a\n");
        Long userId = seedUser("mcp-set-metadata-read@example.com");
        UUID connection = seedConnection(userId, "set-metadata-read-owned");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("set_object_metadata")
                    .arguments(Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "key",
                            "read-only.csv",
                            "set",
                            Map.of("stage", "final")))
                    .build());

            assertThat(result.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(result)).contains("Write files").contains("Replace and delete");
        }
    }

    /**
     * A key with nothing there is an answer the model can act on, not a storage error it has to
     * interpret, and so is a folder named without its slash.
     */
    @Test
    void getObjectMetadataAnswersAMissingKeyAndAFolderRatherThanFailing() {
        adminS3().putObject(b -> b.bucket(BUCKET).key("docs/a.csv"), RequestBody.fromString("a\n"));
        Long userId = seedUser("mcp-object-metadata-missing@example.com");
        UUID connection = seedConnection(userId, "object-metadata-missing-owned");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult missing = client.callTool(McpSchema.CallToolRequest.builder("get_object_metadata")
                    .arguments(Map.of(
                            "connectionId", connection.toString(), "bucket", BUCKET, "key", "does-not-exist.csv"))
                    .build());
            McpSchema.CallToolResult folder = client.callTool(McpSchema.CallToolRequest.builder("get_object_metadata")
                    .arguments(Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", "docs"))
                    .build());

            assertThat(missing.isError()).isNotEqualTo(Boolean.TRUE);
            JsonNode nothing = MAPPER.readTree(textOf(missing));
            assertThat(nothing.path("exists").asBoolean()).isFalse();
            assertThat(nothing.path("isFolder").asBoolean()).isFalse();
            // What a write there could do: everything the owner may, narrowed to this token's List and Open.
            assertThat(nothing.path("allowed").toString()).isEqualTo("[\"LIST\",\"OPEN\"]");

            assertThat(folder.isError()).isNotEqualTo(Boolean.TRUE);
            JsonNode docs = MAPPER.readTree(textOf(folder));
            assertThat(docs.path("exists").asBoolean()).isTrue();
            assertThat(docs.path("isFolder").asBoolean()).isTrue();
            assertThat(docs.path("allowed").toString()).isEqualTo("[\"LIST\",\"OPEN\"]");
        }
    }
}
