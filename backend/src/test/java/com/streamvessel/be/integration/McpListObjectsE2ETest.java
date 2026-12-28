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
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * {@code list_objects}'s paging, driven over the wire: the tool is not a pass-through — it clamps
 * the page size against its own properties, chooses the delimiter from {@code recursive}, and
 * derives {@code truncated} in its own DTO mapping. The recursive case lives in
 * {@code McpSearchE2ETest} beside the other flat walks.
 *
 * <p>Every argument goes through {@code McpSchema.CallToolRequest} rather than a Java call, because
 * a Java-argument test never asks whether the argument reached the server — an {@code Integer
 * pageSize} dropped by the schema hands a model 100 objects where it asked for 3, with nothing red.
 */
class McpListObjectsE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-list-objects-e2e";
    /** Three full pages plus a short one at a page size of 3 — a token has to survive twice. */
    private static final int SEEDED = 7;

    private static final int PAGE_SIZE = 3;
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private UUID connection;
    private String token;

    @BeforeEach
    void seedObjects() {
        freshBucket(BUCKET);
        // Flat keys: these cases leave recursive unset, so anything foldered would come back as a
        // common prefix — a second variable this test has no reason to carry.
        IntStream.range(0, SEEDED).forEach(i -> put(BUCKET, keyOf(i), "body-%d".formatted(i)));

        Long userId = seedUser("mcp-list-objects@example.com");
        connection = seedConnection(userId, "list-objects-owned");
        token = mint(userId, McpScope.READ);
    }

    /** A dropped {@code pageSize} fails on the first page's size; a dropped {@code pageToken}
     *  fails because page two repeats page one. */
    @Test
    void pagingWithAPageSizeAndAPageTokenWalksTheBucketOnceWithoutRepeatingOrSkippingAKey() {
        List<String> walked = new ArrayList<>();

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            JsonNode first = listObjects(client, PAGE_SIZE, null);
            assertThat(keysOf(first))
                    .as("the requested page size has to reach the server, not just the tool method")
                    .hasSize(PAGE_SIZE);
            assertThat(first.path("truncated").asBoolean())
                    .as("%d objects seeded, %d returned — more is left", SEEDED, PAGE_SIZE)
                    .isTrue();
            assertThat(first.path("nextPageToken").asString()).isNotEmpty();
            walked.addAll(keysOf(first));

            JsonNode second =
                    listObjects(client, PAGE_SIZE, first.path("nextPageToken").asString());
            assertThat(keysOf(second)).hasSize(PAGE_SIZE);
            assertThat(keysOf(second))
                    .as("the token has to continue the listing; a dropped one restarts it")
                    .doesNotContainAnyElementsOf(walked)
                    .first()
                    .isEqualTo(keyOf(PAGE_SIZE));
            assertThat(second.path("truncated").asBoolean()).isTrue();
            walked.addAll(keysOf(second));

            JsonNode last =
                    listObjects(client, PAGE_SIZE, second.path("nextPageToken").asString());
            assertThat(keysOf(last)).hasSize(SEEDED - 2 * PAGE_SIZE);
            assertThat(last.path("truncated").asBoolean())
                    .as("the final page must not invite a call that returns nothing")
                    .isFalse();
            assertThat(last.hasNonNull("nextPageToken"))
                    .as("truncated=false with a token still attached is a contradiction a model " + "would act on")
                    .isFalse();
            walked.addAll(keysOf(last));
        }

        assertThat(walked)
                .as("the three pages are the bucket, each key exactly once and in key order")
                .containsExactlyElementsOf(IntStream.range(0, SEEDED)
                        .mapToObj(McpListObjectsE2ETest::keyOf)
                        .toList());
    }

    /** A zero page size clamps to one object, never to S3's error and never to the default —
     *  asking for 0 and getting 100 back is what a schema-dropped {@code Integer} looks like. */
    @Test
    void aPageSizeBelowTheFloorIsClampedToOneObjectRatherThanRefusedOrDefaulted() {
        try (McpSyncClient client = connect(token)) {
            client.initialize();

            JsonNode clamped = listObjects(client, 0, null);

            assertThat(keysOf(clamped)).containsExactly(keyOf(0));
            assertThat(clamped.path("truncated").asBoolean()).isTrue();
        }
    }

    /** Positive control: a tool with paging broken outright passes the walk above and fails here. */
    @Test
    void anUnpagedListingReturnsTheWholeBucketInOnePage() {
        try (McpSyncClient client = connect(token)) {
            client.initialize();

            JsonNode all = listObjects(client, null, null);

            assertThat(keysOf(all)).hasSize(SEEDED);
            assertThat(all.path("truncated").asBoolean()).isFalse();
            assertThat(all.hasNonNull("nextPageToken")).isFalse();
        }
    }

    /** A {@code prefix} dropped by the generated schema silently lists the whole bucket root. */
    @Test
    void aPrefixArgumentActuallyScopesTheListingToThatFolderRatherThanTheBucketRoot() {
        put(BUCKET, "folder/nested-a.txt", "a");
        put(BUCKET, "folder/nested-b.txt", "b");
        put(BUCKET, "other/unrelated.txt", "c");

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            Map<String, Object> arguments =
                    Map.of("connectionId", connection.toString(), "bucket", BUCKET, "prefix", "folder/");
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("list_objects")
                    .arguments(arguments)
                    .build());

            assertThat(result.isError()).as("%s", result).isNotEqualTo(Boolean.TRUE);
            JsonNode listing = MAPPER.readTree(textOf(result));
            assertThat(keysOf(listing))
                    .as("the SEEDED root objects and the sibling folder must not leak in")
                    .containsExactlyInAnyOrder("folder/nested-a.txt", "folder/nested-b.txt");
        }
    }

    private JsonNode listObjects(McpSyncClient client, Integer pageSize, String pageToken) {
        Map<String, Object> arguments = new HashMap<>(Map.of("connectionId", connection.toString(), "bucket", BUCKET));
        if (pageSize != null) {
            arguments.put("pageSize", pageSize);
        }
        if (pageToken != null) {
            arguments.put("pageToken", pageToken);
        }
        return jsonOf(client.callTool(McpSchema.CallToolRequest.builder("list_objects")
                .arguments(arguments)
                .build()));
    }

    private static String keyOf(int index) {
        return "object-%02d.txt".formatted(index);
    }
}
