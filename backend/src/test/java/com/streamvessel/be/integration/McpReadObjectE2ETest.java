package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.token.McpScope;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * What {@code read_object} hands a model, over the real transport and against a real backend —
 * {@code head} on the large object below is also the one place the abort-early read runs against a
 * real S3 connection rather than a fake stream.
 *
 * <p>Every fixture the samplers run against is newline-terminated, as log files are;
 * {@code notes.txt} stays unterminated deliberately, since a whole-object read must hand back
 * exactly the bytes that were stored.
 */
class McpReadObjectE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-read-object-e2e";
    /** Comfortably past the inline cap, so every sampling branch is a real partial read. */
    private static final int LARGE_LINES = 200_000;
    /** Lines long enough that a {@code tail} window holds fewer of them than are asked for. */
    private static final int WIDE_LINES = 40;

    private static final int WIDE_LINE_LENGTH = 4_999;
    private static final ObjectMapper MAPPER = new ObjectMapper();

    @BeforeEach
    void seedBucket() {
        freshBucket(BUCKET);
    }

    @Test
    void aSmallTextObjectIsReturnedInline() {
        put(BUCKET, "notes.txt", "hello\nworld", "text/plain");

        JsonNode result = readObject("notes.txt", null, null);

        assertThat(result.path("content").asString()).isEqualTo("hello\nworld");
        assertThat(result.path("truncated").asBoolean()).isFalse();
        assertThat(result.path("size").asLong()).isEqualTo(11);
        assertThat(result.hasNonNull("downloadUrl")).isFalse();
    }

    /** Every other fixture here is ASCII, which makes {@code size == content.length()} hold by
     *  accident. */
    @Test
    void aNonAsciiObjectReportsItsByteLengthAndIsNotCalledTruncated() {
        String body = "héllo wörld\nzweite zeile\n";
        put(BUCKET, "umlauts.txt", body, "text/plain; charset=utf-8");

        JsonNode result = readObject("umlauts.txt", null, null);

        assertThat(result.path("content").asString()).isEqualTo(body);
        assertThat(result.path("truncated").asBoolean()).isFalse();
        assertThat(result.path("size").asLong()).isEqualTo(bytesOf(body)).isGreaterThan(body.length());
    }

    @Test
    void aLargeTextObjectWithoutASampleComesBackAsALinkThatNamesTheRecovery() {
        String body = largeBody();
        put(BUCKET, "big.log", body, "text/plain");

        JsonNode result = readObject("big.log", null, null);

        assertThat(result.hasNonNull("content")).isFalse();
        assertThat(result.path("downloadUrl").asString()).startsWith("http");
        assertThat(result.path("reason").asString())
                .contains("head")
                .contains("tail")
                .as("a link with no stated lifetime invites the model to pass it on as durable")
                .contains("expires in 15 minutes");
        assertThat(result.path("size").asLong()).isEqualTo(bytesOf(body));
    }

    @Test
    void headSamplesTheLeadingLinesOfALargeObject() {
        String body = largeBody();
        put(BUCKET, "big.log", body, "text/plain");

        JsonNode result = readObject("big.log", 3, null);

        assertThat(result.path("content").asString()).isEqualTo("line-00000\nline-00001\nline-00002\n");
        assertThat(result.path("truncated").asBoolean()).isTrue();
        assertThat(result.path("size").asLong()).isEqualTo(bytesOf(body));
    }

    /** Asking for more lines than the cap can hold is what puts the cap, rather than the line
     *  count, in charge of where the sample ends. */
    @Test
    void headNeverServesThePartialFinalLineTheCapCutOff() {
        put(BUCKET, "big.log", largeBody(), "text/plain");

        JsonNode result = readObject("big.log", LARGE_LINES, null);

        String content = result.path("content").asString();
        assertThat(content).endsWith("\n").isNotEqualTo(largeBody());
        assertThat(content.lines())
                .allSatisfy(line -> assertThat(line)
                        .as("a cap fragment presented as a whole line")
                        .matches("line-\\d{5}"));
        assertThat(result.path("truncated").asBoolean()).isTrue();
    }

    /** {@code tail}'s window is 4KB per line asked for, so one wider line leaves it holding no
     *  complete line — and empty content would read as an empty tail. */
    @Test
    void tailFailsWithAWayOutWhenTheLastLineOutrunsItsWindow() {
        put(BUCKET, "wide.log", wideBody(), "text/plain");

        String error = readObjectError("wide.log", null, 1);

        assertThat(error).contains("head").contains("widens").doesNotContain("x".repeat(64));
    }

    @Test
    void tailSamplesTheTrailingLinesOfALargeObject() {
        put(BUCKET, "big.log", largeBody(), "text/plain");

        JsonNode result = readObject("big.log", null, 2);

        assertThat(result.path("content").asString())
                .isEqualTo("line-%05d\nline-%05d\n".formatted(LARGE_LINES - 2, LARGE_LINES - 1));
        assertThat(result.path("truncated").asBoolean()).isTrue();
    }

    /** With lines this long the window holds fewer than were asked for, which is the case where
     *  nothing else trims the leading fragment. */
    @Test
    void tailNeverServesThePartialFirstLineOfItsWindow() {
        put(BUCKET, "wide.log", wideBody(), "text/plain");

        JsonNode result = readObject("wide.log", null, WIDE_LINES / 4);

        assertThat(result.path("content").asString().lines().toList())
                .isNotEmpty()
                .allSatisfy(line -> assertThat(line)
                        .as("a window fragment presented as a whole line")
                        .hasSize(WIDE_LINE_LENGTH)
                        .startsWith("line-"))
                .last()
                .isEqualTo(wideLine(WIDE_LINES - 1));
        assertThat(result.path("truncated").asBoolean()).isTrue();
    }

    @Test
    void aBinaryObjectComesBackAsALinkWithNoBody() {
        put(BUCKET, "photo.png", "NOT-REALLY-A-PNG-BUT-BINARY", "image/png");

        JsonNode result = readObject("photo.png", null, null);

        assertThat(result.hasNonNull("content")).isFalse();
        assertThat(result.path("downloadUrl").asString()).startsWith("http");
        assertThat(result.path("reason").asString()).contains("binary");
        assertThat(result.toString()).doesNotContain("NOT-REALLY-A-PNG-BUT-BINARY");
    }

    /**
     * The middle of a large object, which neither head nor tail can reach. Asserted against the
     * real bytes rather than a length, because an off-by-one in the inclusive HTTP range would
     * still return the right number of them.
     */
    @Test
    void aByteWindowReadsFromTheMiddleOfALargeObject() {
        String body = largeBody();
        put(BUCKET, "big.log", body, "text/plain");
        int offset = 500_000;
        int length = 40;

        McpSchema.CallToolResult result = callReadObject("big.log", Map.of("offset", offset, "length", length));

        assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
        JsonNode json = jsonOf(result);
        assertThat(json.path("content").asString()).isEqualTo(body.substring(offset, offset + length));
        assertThat(json.path("truncated").asBoolean()).isTrue();
        assertThat(json.path("reason").asString()).contains("Bytes %d to %d".formatted(offset, offset + length - 1));
    }

    /**
     * Two objects with identical bytes, because the harness seeds a user per key and one method
     * cannot seed the same one twice. The first read is the control: without the cap this content
     * comes back inline, so the link below is the cap's doing.
     */
    @Test
    void aPerCallMaxBytesTurnsAnInlineReadIntoALink() {
        put(BUCKET, "capped.txt", "hello there", "text/plain");
        put(BUCKET, "capped-again.txt", "hello there", "text/plain");

        JsonNode inline = readObject("capped.txt", null, null);
        assertThat(inline.path("content").asString()).isEqualTo("hello there");

        McpSchema.CallToolResult capped = callReadObject("capped-again.txt", Map.of("maxBytes", 4));
        assertThat(capped.isError()).isNotEqualTo(Boolean.TRUE);
        JsonNode json = jsonOf(capped);
        assertThat(json.hasNonNull("content")).isFalse();
        assertThat(json.path("downloadUrl").asString()).startsWith("http");
        assertThat(json.path("reason").asString()).contains("limit 4");
    }

    private JsonNode readObject(String key, Integer head, Integer tail) {
        McpSchema.CallToolResult result = callReadObject(key, head, tail);

        assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
        return MAPPER.readTree(textOf(result));
    }

    /** The text of a tool error is all the model sees, so it is the thing worth asserting on. */
    private String readObjectError(String key, Integer head, Integer tail) {
        McpSchema.CallToolResult result = callReadObject(key, head, tail);

        assertThat(result.isError()).isEqualTo(Boolean.TRUE);
        return textOf(result);
    }

    private McpSchema.CallToolResult callReadObject(String key, Integer head, Integer tail) {
        Map<String, Object> sampling = new HashMap<>();
        if (head != null) {
            sampling.put("head", head);
        }
        if (tail != null) {
            sampling.put("tail", tail);
        }
        return callReadObject(key, sampling);
    }

    private McpSchema.CallToolResult callReadObject(String key, Map<String, Object> extra) {
        Long userId = seedUser("mcp-read-%s@example.com".formatted(key));
        UUID connection = seedConnection(userId, "read-owned");
        String minted = mint(userId, McpScope.READ);

        Map<String, Object> arguments =
                new HashMap<>(Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", key));
        arguments.putAll(extra);
        try (McpSyncClient client = connect(minted)) {
            client.initialize();
            return client.callTool(McpSchema.CallToolRequest.builder("read_object")
                    .arguments(arguments)
                    .build());
        } catch (Exception e) {
            throw new AssertionError(e);
        }
    }

    private static String largeBody() {
        return IntStream.range(0, LARGE_LINES)
                .mapToObj("line-%05d\n"::formatted)
                .collect(Collectors.joining());
    }

    private static String wideBody() {
        return IntStream.range(0, WIDE_LINES)
                .mapToObj(line -> wideLine(line) + "\n")
                .collect(Collectors.joining());
    }

    private static String wideLine(int line) {
        String prefix = "line-%02d-".formatted(line);
        return prefix + "x".repeat(WIDE_LINE_LENGTH - prefix.length());
    }

    private static int bytesOf(String body) {
        return body.getBytes(StandardCharsets.UTF_8).length;
    }
}
