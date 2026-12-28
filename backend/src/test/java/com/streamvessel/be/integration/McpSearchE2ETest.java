package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.token.McpScope;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

/**
 * Searching a whole prefix, driven over the wire against a real backend. Every argument that steers
 * these tools is optional, and an optional argument dropped by the generated schema is invisible in
 * the result: a lost {@code recursive} returns a well-formed one-level listing, and a lost
 * {@code glob} would have to be refused rather than silently matching everything.
 */
class McpSearchE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-search-e2e";

    private UUID connection;
    private String token;

    @BeforeEach
    void seedTree() {
        freshBucket(BUCKET);
        put(BUCKET, "data/2024/q1.csv", "a,b");
        put(BUCKET, "data/2024/q2.csv", "c,d,e");
        put(BUCKET, "data/2025/q1.csv", "f");
        put(BUCKET, "data/2025/notes.txt", "not a csv");
        put(BUCKET, "archive/old.csv", "elsewhere");

        Long userId = seedUser("mcp-search@example.com");
        connection = seedConnection(userId, "search-owned");
        token = mint(userId, McpScope.READ);
    }

    /**
     * The whole point of the flag. Without it the listing at {@code data/} is two folder names and
     * no objects, which is a perfectly valid answer to a different question.
     */
    @Test
    void aRecursiveListingReturnsObjectsFromEveryLevelBelowThePrefix() {
        try (McpSyncClient client = connect(token)) {
            client.initialize();

            JsonNode oneLevel = listObjects(client, "data/", null);
            assertThat(keysOf(oneLevel)).isEmpty();
            assertThat(foldersOf(oneLevel)).containsExactlyInAnyOrder("data/2024/", "data/2025/");

            JsonNode recursive = listObjects(client, "data/", true);

            assertThat(keysOf(recursive))
                    .containsExactlyInAnyOrder(
                            "data/2024/q1.csv", "data/2024/q2.csv", "data/2025/q1.csv", "data/2025/notes.txt");
            assertThat(foldersOf(recursive))
                    .as("there are no levels left to open, so offering folder names would invite "
                            + "a second walk of the same keys")
                    .isEmpty();
        }
    }

    /** One call for what cost one call per sub-folder before, and the sibling tree stays out. */
    @Test
    void aGlobFindsMatchesAtEveryDepthUnderThePrefixAndNowhereElse() {
        try (McpSyncClient client = connect(token)) {
            client.initialize();

            JsonNode found = find(client, Map.of("prefix", "data/", "glob", "*.csv"));

            assertThat(keysOf(found))
                    .containsExactlyInAnyOrder("data/2024/q1.csv", "data/2024/q2.csv", "data/2025/q1.csv");
            assertThat(found.path("scanned").asInt())
                    .as("the non-matching key was examined and paid for")
                    .isEqualTo(4);
            assertThat(found.path("truncated").asBoolean()).isFalse();
        }
    }

    @Test
    void aRegexMatchesByShapeRatherThanByName() {
        try (McpSyncClient client = connect(token)) {
            client.initialize();

            JsonNode found = find(client, Map.of("regex", "^data/2024/"));

            assertThat(keysOf(found)).containsExactlyInAnyOrder("data/2024/q1.csv", "data/2024/q2.csv");
        }
    }

    /**
     * The limit is what stops a match list from being the whole bucket, so a dropped one would be
     * silent until a wide search filled a model's context.
     */
    @Test
    void aResultLimitCapsTheMatchesAndSaysMoreWereLeft() {
        try (McpSyncClient client = connect(token)) {
            client.initialize();

            JsonNode found = find(client, Map.of("glob", "*.csv", "limit", 2));

            assertThat(keysOf(found)).hasSize(2);
            assertThat(found.path("truncated").asBoolean())
                    .as("a capped list reported as complete is a wrong answer, not a short one")
                    .isTrue();
            assertThat(found.path("note").asString()).contains("more may match");
        }
    }

    /** Neither pattern is a refusal the model can act on, not an unfiltered listing of everything. */
    @Test
    void aSearchWithNoPatternIsRefusedRatherThanMatchingEverything() {
        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("find_objects")
                    .arguments(Map.of("connectionId", connection.toString(), "bucket", BUCKET))
                    .build());

            assertThat(result.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(result)).contains("exactly one");
        }
    }

    @Test
    void statPrefixAddsUpEveryObjectBelowThePrefix() {
        try (McpSyncClient client = connect(token)) {
            client.initialize();

            JsonNode stats = jsonOf(client.callTool(McpSchema.CallToolRequest.builder("stat_prefix")
                    .arguments(Map.of("connectionId", connection.toString(), "bucket", BUCKET, "prefix", "data/"))
                    .build()));

            assertThat(stats.path("objects").asInt()).isEqualTo(4);
            assertThat(stats.path("totalBytes").asLong())
                    .as("3 + 5 + 1 + 9 bytes, from the sizes the backend reports")
                    .isEqualTo(18L);
            assertThat(stats.path("largest").path("key").asString()).isEqualTo("data/2025/notes.txt");
            assertThat(stats.path("truncated").asBoolean()).isFalse();
            assertThat(stats.path("newest").path("key").asString()).isNotEmpty();
        }
    }

    private JsonNode find(McpSyncClient client, Map<String, Object> extra) {
        Map<String, Object> arguments = new HashMap<>(extra);
        arguments.put("connectionId", connection.toString());
        arguments.put("bucket", BUCKET);
        return jsonOf(client.callTool(McpSchema.CallToolRequest.builder("find_objects")
                .arguments(arguments)
                .build()));
    }

    private JsonNode listObjects(McpSyncClient client, String prefix, Boolean recursive) {
        Map<String, Object> arguments =
                new HashMap<>(Map.of("connectionId", connection.toString(), "bucket", BUCKET, "prefix", prefix));
        if (recursive != null) {
            arguments.put("recursive", recursive);
        }
        return jsonOf(client.callTool(McpSchema.CallToolRequest.builder("list_objects")
                .arguments(arguments)
                .build()));
    }

    private static List<String> foldersOf(JsonNode node) {
        List<String> folders = new ArrayList<>();
        node.path("folders").forEach(folder -> folders.add(folder.asString()));
        return folders;
    }
}
