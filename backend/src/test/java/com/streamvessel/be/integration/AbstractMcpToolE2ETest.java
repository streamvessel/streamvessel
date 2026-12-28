package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenScope;
import com.streamvessel.be.mcp.token.McpTokenService;
import io.modelcontextprotocol.client.McpClient;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.client.transport.HttpClientStreamableHttpTransport;
import io.modelcontextprotocol.spec.McpSchema;
import io.restassured.response.Response;
import io.restassured.specification.RequestSpecification;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.HttpHeaders;
import software.amazon.awssdk.core.sync.RequestBody;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Harness for tool tests driven over the real streamable-HTTP transport — the only vantage point
 * from which what the <em>model</em> receives can be asserted.
 */
public abstract class AbstractMcpToolE2ETest extends AbstractS3E2ETest {

    /** The transport's session header, spelled once so no test has to remember its casing. */
    protected static final String SESSION_HEADER = "Mcp-Session-Id";

    private static final ObjectMapper MAPPER = new ObjectMapper();

    /** Protected: the stream-lifetime tests drive /mcp on a raw connection, below rest-assured. */
    @LocalServerPort
    protected int mcpPort;

    @Autowired
    protected McpTokenService mcpTokenService;

    /**
     * A token's plaintext, which is all a tool test ever wants of one. The label is fixed because
     * nothing here asserts on it; a test that needs an expiry or the row's id calls the service.
     */
    protected String mint(Long userId, McpScope preset) {
        return mint(userId, preset.filePermissions());
    }

    protected String mint(Long userId, FilePermissions filePermissions) {
        return mcpTokenService.mint(userId, "e2e", filePermissions, null).plaintext();
    }

    /** A token restricted to the connections, buckets and prefixes named by {@code scopes}. No
     *  rows at all is the whole account, which {@link #mint} gives. */
    protected String mintScoped(Long userId, McpScope preset, McpTokenScope... scopes) {
        return mintScoped(userId, preset.filePermissions(), scopes);
    }

    protected String mintScoped(Long userId, FilePermissions filePermissions, McpTokenScope... scopes) {
        return mcpTokenService
                .mint(userId, "e2e-scoped", filePermissions, null, List.of(scopes))
                .plaintext();
    }

    /** Seeds one text/plain object straight through the admin client, bypassing the server. */
    protected void put(String bucket, String key, String body) {
        put(bucket, key, body, "text/plain");
    }

    protected void put(String bucket, String key, String body, String contentType) {
        adminS3().putObject(b -> b.bucket(bucket).key(key).contentType(contentType), RequestBody.fromString(body));
    }

    /** An object's bytes as UTF-8 — what "the destination still says X" assertions read. */
    protected String bodyOf(String bucket, String key) {
        return new String(
                adminS3().getObjectAsBytes(b -> b.bucket(bucket).key(key)).asByteArray(), StandardCharsets.UTF_8);
    }

    protected McpSyncClient connect(String bearerToken) {
        return connect(bearerToken, Map.of());
    }

    /** With headers on every request, such as the forwarded ones a proxy adds. */
    protected McpSyncClient connect(String bearerToken, Map<String, String> headers) {
        HttpClientStreamableHttpTransport transport = HttpClientStreamableHttpTransport.builder(
                        "http://localhost:" + mcpPort)
                .endpoint("/be/mcp")
                .httpRequestCustomizer((builder, method, uri, body, context) -> {
                    builder.header(HttpHeaders.AUTHORIZATION, "Bearer " + bearerToken);
                    headers.forEach(builder::header);
                })
                .build();
        return McpClient.sync(transport)
                .requestTimeout(Duration.ofSeconds(20))
                .initializationTimeout(Duration.ofSeconds(20))
                .build();
    }

    /** Calls a tool and returns its result as it came, error or not. */
    protected static McpSchema.CallToolResult call(McpSyncClient client, String tool, Map<String, Object> arguments) {
        return client.callTool(
                McpSchema.CallToolRequest.builder(tool).arguments(arguments).build());
    }

    /** A successful tool result as JSON. The success check is here because forgetting it turns an
     *  error result into an assertion about an error message's text. */
    protected static JsonNode jsonOf(McpSchema.CallToolResult result) {
        assertThat(result.isError()).as("%s", result).isNotEqualTo(Boolean.TRUE);
        return MAPPER.readTree(textOf(result));
    }

    /** The {@code key} of every entry under {@code objects} — the listing and both search tools. */
    protected static List<String> keysOf(JsonNode payload) {
        List<String> keys = new ArrayList<>();
        payload.path("objects").forEach(entry -> keys.add(entry.path("key").asString()));
        return keys;
    }

    protected static String textOf(McpSchema.CallToolResult result) {
        return result.content().stream()
                .filter(McpSchema.TextContent.class::isInstance)
                .map(content -> ((McpSchema.TextContent) content).text())
                .findFirst()
                .orElseThrow(() -> new AssertionError("no text content in " + result));
    }

    /**
     * One raw JSON-RPC frame, for the cases the SDK client hides: it either owns the session or
     * turns a transport-level answer into an exception, and a frame it would never send cannot be
     * sent through it at all.
     */
    protected static Response jsonRpc(String bearerToken, String sessionId, String body) {
        RequestSpecification request = given().header(HttpHeaders.AUTHORIZATION, "Bearer " + bearerToken)
                .contentType("application/json")
                .accept("application/json, text/event-stream")
                .body(body);
        if (sessionId != null) {
            request = request.header(SESSION_HEADER, sessionId);
        }
        return request.when().post("/mcp");
    }

    /** The handshake's opening frame, unasserted, for the tests that expect it to be refused. */
    protected static Response initialize(String bearerToken) {
        return jsonRpc(bearerToken, null, """
                {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":\
                "2025-06-18","capabilities":{},"clientInfo":{"name":"e2e","version":"1"}}}""");
    }

    /** Completes the handshake by hand and returns the session id the transport assigned. */
    protected static String openSession(String bearerToken) {
        String sessionId =
                initialize(bearerToken).then().statusCode(200).extract().header(SESSION_HEADER);
        jsonRpc(bearerToken, sessionId, """
                {"jsonrpc":"2.0","method":"notifications/initialized"}""").then().statusCode(202);
        return sessionId;
    }
}
