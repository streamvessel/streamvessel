package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.transport.McpListeningStreamRefusalFilter;
import com.streamvessel.be.mcp.transport.McpResponseStreamTimeoutFilter;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpError;
import io.modelcontextprotocol.spec.McpSchema;
import io.restassured.response.Response;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;

/**
 * What the server does with input the tool layer never sees: an unknown tool, arguments the schema
 * rejects, a frame that is not JSON-RPC at all, a method with no handler, and the session lifecycle
 * around them.
 *
 * <p>Most rejections here are followed by a working call on the same session, and that half matters
 * as much as the rejection: a server that answered a bad frame by killing the session, or by
 * leaving the response stream open, would pass everywhere else. The exception is
 * {@link #deletingTheSessionEndsItAndALaterCallOnItIsRefused}, where an unusable session is the
 * point — its control runs before the DELETE instead.
 */
class McpProtocolE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-protocol-e2e";

    /** Derived from the cap rather than restated, so raising one cannot outgrow the other. */
    private static final Duration LEAK_DEADLINE = McpResponseStreamTimeoutFilter.TIMEOUT.multipliedBy(6);

    /** The cap is read from configuration, not restated: the test follows what the app ships. */
    @Autowired
    private McpProperties mcpProperties;

    @BeforeEach
    void seedBucket() {
        freshBucket(BUCKET);
    }

    /**
     * An unknown tool is a JSON-RPC <em>error</em> (-32602), not a {@code CallToolResult} with
     * {@code isError=true}, so a model can never read it as a tool that ran and failed.
     *
     * <p>The code is asserted, not the message: upstream builds that message from a hardcoded
     * literal and puts the name the caller asked for in {@code data}.
     */
    @Test
    void anUnknownToolIsRefusedAsAProtocolErrorAndTheSessionSurvivesIt() {
        Long userId = seedUser("mcp-unknown-tool@example.com");
        UUID connection = seedConnection(userId, "protocol-owned");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            assertThatThrownBy(() -> client.callTool(
                            McpSchema.CallToolRequest.builder("no_such_tool").build()))
                    .isInstanceOf(McpError.class)
                    .extracting(thrown -> ((McpError) thrown).getJsonRpcError().code())
                    .isEqualTo(McpSchema.ErrorCodes.INVALID_PARAMS);

            McpSchema.CallToolResult afterwards = client.callTool(
                    McpSchema.CallToolRequest.builder("list_connections").build());

            assertThat(afterwards.isError())
                    .as("positive control: the same session still serves a real call, so the "
                            + "refusal above is dispatch and not a session the error destroyed")
                    .isNotEqualTo(Boolean.TRUE);
            assertThat(textOf(afterwards)).contains(connection.toString());
        }
    }

    /** A {@code @McpToolParam} that stopped reaching the wire as {@code required} would let the
     *  call through with {@code bucket=null} and fail down in storage instead. */
    @Test
    void aCallMissingARequiredArgumentIsRejectedByTheSchemaRatherThanReachingStorage() {
        Long userId = seedUser("mcp-missing-arg@example.com");
        UUID connection = seedConnection(userId, "schema-owned");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult refused = client.callTool(McpSchema.CallToolRequest.builder("list_objects")
                    .arguments(Map.of("connectionId", connection.toString()))
                    .build());

            assertThat(refused.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(refused))
                    .as("the missing parameter must be named, and named by the schema")
                    .contains("required")
                    .contains("bucket");
            assertThat(textOf(refused))
                    .as("a storage-side error here means the call reached S3 with a null bucket")
                    .doesNotContain("NoSuchBucket")
                    .doesNotContain("Storage");

            McpSchema.CallToolResult allowed = client.callTool(McpSchema.CallToolRequest.builder("list_objects")
                    .arguments(Map.of("connectionId", connection.toString(), "bucket", BUCKET))
                    .build());

            assertThat(allowed.isError())
                    .as("positive control: the identical call with the argument present succeeds")
                    .isNotEqualTo(Boolean.TRUE);
        }
    }

    /**
     * An optional {@code @McpToolParam} generates its bare JSON type, never a nullable union, so an
     * explicit {@code null} might be expected to fail as a type mismatch. It does not: a null
     * argument is invisible to the schema's validator, indistinguishable from an absent one, and
     * reaches the tool method as a real Java {@code null} — which is why every tool null-coalesces
     * its optional parameters (see {@code McpStrictToolSchemas}). Pinned as decided behaviour.
     */
    @Test
    void anExplicitJsonNullForAnOptionalArgumentIsSilentlyTreatedTheSameAsOmittingIt() {
        Long userId = seedUser("mcp-null-arg@example.com");
        UUID connection = seedConnection(userId, "null-arg-owned");
        String token = mint(userId, McpScope.READ);
        String session = openSession(token);

        String nulledOptional =
                jsonRpc(token, session, """
                {"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"list_objects",\
                "arguments":{"connectionId":"%s","bucket":"%s","pageSize":null}}}\
                """.formatted(connection, BUCKET)).asString();

        assertThat(nulledOptional)
                .as("a null OPTIONAL argument must not be reported as a schema violation")
                .contains("\"isError\":false")
                .doesNotContain("validation")
                .doesNotContain("required property");

        String nulledRequired =
                jsonRpc(token, session, """
                {"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"list_objects",\
                "arguments":{"connectionId":"%s","bucket":null}}}\
                """.formatted(connection)).asString();
        String omittedRequired =
                jsonRpc(token, session, """
                {"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"list_objects",\
                "arguments":{"connectionId":"%s"}}}\
                """.formatted(connection)).asString();

        assertThat(nulledRequired)
                .as("a null REQUIRED argument fails the same way an absent one does — a missing "
                        + "property, not a type mismatch on the value that was actually sent")
                .contains("required property 'bucket' not found");
        assertThat(omittedRequired).contains("required property 'bucket' not found");

        assertThat(listConnections(token, session).asString())
                .as("positive control: the session serves a real call after all three above")
                .contains(connection.toString());
    }

    /**
     * The other half of the same schema: an argument the tool never declared. Unless the schema
     * forbids it, {@code delete_prefix {"keyPrefix":"logs/","dryRun":true}} is accepted, the
     * {@code dryRun} is dropped, and everything under the prefix is deleted with
     * {@code isError:false}. {@code confirm}, {@code force} and {@code preview} are the same call.
     */
    @Test
    void anUndeclaredArgumentIsRefusedRatherThanDroppedByADestructiveTool() {
        Long userId = seedUser("mcp-unknown-arg@example.com");
        UUID connection = seedConnection(userId, "strict-schema-owned");
        put(BUCKET, "logs/a.txt", "a");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult refused = client.callTool(McpSchema.CallToolRequest.builder("delete_prefix")
                    .arguments(Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "keyPrefix",
                            "logs/",
                            "dryRun",
                            true))
                    .build());

            assertThat(refused.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(refused))
                    .as("the argument the server would not honour has to be named")
                    .contains("dryRun");
            assertThat(objectExists(BUCKET, "logs/a.txt"))
                    .as("a refused call that deleted anything is the whole defect")
                    .isTrue();

            McpSchema.CallToolResult allowed = client.callTool(McpSchema.CallToolRequest.builder("delete_prefix")
                    .arguments(Map.of("connectionId", connection.toString(), "bucket", BUCKET, "keyPrefix", "logs/"))
                    .build());
            assertThat(allowed.isError())
                    .as("positive control: the identical call without the argument still runs")
                    .isNotEqualTo(Boolean.TRUE);
        }

        assertThat(objectExists(BUCKET, "logs/a.txt")).isFalse();
    }

    /** All of them, on the schema the client actually receives: a tool added later inherits the
     *  guard, and this fails if that stops being true. */
    @Test
    void everyAdvertisedToolSchemaRefusesUndeclaredArguments() {
        Long userId = seedUser("mcp-strict-schema@example.com");
        seedConnection(userId, "strict-schema-list");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.ListToolsResult tools = client.listTools();

            assertThat(tools.tools())
                    .hasSize(55)
                    .allSatisfy(tool -> assertThat(tool.inputSchema())
                            .as("%s advertises a schema that accepts anything", tool.name())
                            .containsEntry("additionalProperties", false));
        }
    }

    /** The frame goes on the wire by hand; the SDK client would never send it. */
    @Test
    void aMalformedFrameIsAnsweredAsAJsonRpcErrorWithoutBreakingTheSession() {
        Long userId = seedUser("mcp-malformed@example.com");
        UUID connection = seedConnection(userId, "malformed-owned");
        String token = mint(userId, McpScope.READ);
        String session = openSession(token);

        Response malformed = jsonRpc(token, session, "{ this is not json");

        assertThat(malformed.statusCode()).isEqualTo(400);
        assertThat(malformed.asString())
                .as("what upstream answers an unparseable frame with. JSON-RPC prescribes -32700 "
                        + "for that and -32600 for a parsed frame that is not a valid request, so "
                        + "this pins the SDK's behaviour, not the spec")
                .contains("-32600");
        assertThat(malformed.asString())
                .as("an error body must never echo the credential that reached it")
                .doesNotContain("svmcp_");
        assertNoStackTrace(malformed.asString());

        assertThat(listConnections(token, session).asString())
                .as("positive control: the session is still usable after the garbage frame")
                .contains(connection.toString());
    }

    /** A disconnect that does not actually end the session leaves server-side state behind for the
     *  life of the process. */
    @Test
    void deletingTheSessionEndsItAndALaterCallOnItIsRefused() {
        Long userId = seedUser("mcp-session-end@example.com");
        UUID connection = seedConnection(userId, "session-owned");
        String token = mint(userId, McpScope.READ);
        String session = openSession(token);

        assertThat(listConnections(token, session).asString())
                .as("positive control: the session works before it is deleted")
                .contains(connection.toString());

        given().header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                .header(SESSION_HEADER, session)
                .when()
                .delete("/mcp")
                .then()
                .statusCode(200);

        Response afterwards = listConnections(token, session);

        assertThat(afterwards.statusCode()).isEqualTo(404);
        assertThat(afterwards.asString()).contains("Session not found");
        assertThat(afterwards.asString())
                .as("a terminated session must not still answer with the user's data")
                .doesNotContain(connection.toString());
        assertNoStackTrace(afterwards.asString());
    }

    /**
     * {@code initialize} puts an entry in the transport's session map, and what bounds it per token
     * is the cap on this chain. At the cap a new session is served and the least recently used
     * one is ended in the transport, as ChatGPT's connector needs: it initializes before every call
     * and never ends a session. The ended session answers 404, the spec's signal to initialize again.
     */
    @Test
    void aTokenAtItsCapGetsANewSessionAndItsOldestIsEnded() throws InterruptedException {
        Long userId = seedUser("mcp-session-cap@example.com");
        UUID connection = seedConnection(userId, "session-cap-owned");
        String token = mint(userId, McpScope.READ);
        List<String> held = IntStream.range(0, mcpProperties.session().maxPerToken())
                .mapToObj(index -> openSession(token))
                .toList();

        String fresh = openSession(token);

        assertThat(listConnections(token, fresh).asString())
                .as("the session beyond the cap is served, not refused")
                .contains(connection.toString());
        // The oldest is ended once the new session exists, which can trail its response by a moment.
        Response oldest = listConnections(token, held.getFirst());
        for (int attempt = 0; oldest.statusCode() != 404 && attempt < 50; attempt++) {
            Thread.sleep(100);
            oldest = listConnections(token, held.getFirst());
        }
        assertThat(oldest.statusCode())
                .as("the least recently used session was ended in the transport, not only uncounted")
                .isEqualTo(404);
        assertThat(oldest.asString()).doesNotContain(connection.toString());
        assertNoStackTrace(oldest.asString());
        assertThat(listConnections(token, held.get(1)).asString())
                .as("positive control: ending the oldest must not disturb the others")
                .contains(connection.toString());
    }

    /**
     * mcp-core 2.0.0 omits {@code closeGracefully()} on the handler-missing branch and the
     * transport asks for {@code Duration.ZERO}, which the servlet spec reads as no timeout — so one
     * authenticated client can pin a Tomcat connection and a session stream per call.
     *
     * <p>Raw connection rather than rest-assured: the two endings have to be told apart, and a
     * stream that stays open shows up only as a read that never returns.
     */
    @Test
    void anUnknownMethodIsAnsweredAndItsOrphanedStreamIsReclaimedRatherThanLeftOpen() throws IOException {
        Long userId = seedUser("mcp-unknown-method@example.com");
        UUID connection = seedConnection(userId, "unknown-method-owned");
        String token = mint(userId, McpScope.READ);
        String session = openSession(token);

        long startedAt = System.nanoTime();
        String delivered = postAndReadUntilTheStreamEnds(token, session, """
                        {"jsonrpc":"2.0","id":9,"method":"no/such/method"}""");
        Duration held = Duration.ofNanos(System.nanoTime() - startedAt);

        assertThat(delivered)
                .as("the cap reclaims the stream; it must not swallow the answer that was already " + "written to it")
                .contains("-32601");
        // The deadline above only says the read returned; this says the cap is what returned it.
        assertThat(held)
                .as("reclaimed after %s", held)
                .isLessThan(McpResponseStreamTimeoutFilter.TIMEOUT.multipliedBy(3));

        assertThat(listConnections(token, session).asString())
                .as("positive control: capping one orphaned stream must not end the session")
                .contains(connection.toString());
    }

    /**
     * The server offers no listening stream, so a GET is refused the way the spec provides for it,
     * rather than held open for keep-alives to find dead after the client has gone. The refusal must
     * not touch the session: a client told 405 carries on in request-response mode.
     */
    @Test
    void aGetIsRefusedAsNoListeningStreamAndTheSessionKeepsServing() throws IOException {
        Long userId = seedUser("mcp-listening-stream@example.com");
        UUID connection = seedConnection(userId, "listening-owned");
        String token = mint(userId, McpScope.READ);
        String session = openSession(token);

        HttpURLConnection listening = mcpConnection("GET", token, session);
        listening.setRequestProperty(HttpHeaders.ACCEPT, MediaType.TEXT_EVENT_STREAM_VALUE);
        try {
            assertThat(listening.getResponseCode()).isEqualTo(HttpStatus.METHOD_NOT_ALLOWED.value());
            assertThat(listening.getHeaderField(HttpHeaders.ALLOW))
                    .isEqualTo(McpListeningStreamRefusalFilter.ALLOWED_METHODS);
        } finally {
            listening.disconnect();
        }

        assertThat(listConnections(token, session).asString())
                .as("positive control: refusing the stream must not end the session")
                .contains(connection.toString());
    }

    private Response listConnections(String token, String session) {
        return jsonRpc(token, session, """
                {"jsonrpc":"2.0","id":2,"method":"tools/call",\
                "params":{"name":"list_connections","arguments":{}}}""");
    }

    /**
     * The transport hands {@code McpError} straight to {@code ServerResponse.body(...)}, so Jackson
     * writes 80+ stack frames beside the JSON-RPC error unless {@code McpErrorMixin} strips them.
     * {@code server.error.include-stacktrace=never} does not reach a response body object.
     */
    private static void assertNoStackTrace(String body) {
        assertThat(body)
                .as("a transport error must not ship a Java stack trace to the caller")
                .doesNotContain("stackTrace")
                .doesNotContain("lineNumber")
                .doesNotContain("com.streamvessel.be")
                .doesNotContain("org.springframework.security");
    }

    /** POSTs one frame and reads the response stream to its end, failing if it never ends. */
    private String postAndReadUntilTheStreamEnds(String token, String session, String frame) throws IOException {
        HttpURLConnection post = mcpConnection("POST", token, session);
        post.setDoOutput(true);
        post.setRequestProperty(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE);
        post.setReadTimeout((int) LEAK_DEADLINE.toMillis());
        try (OutputStream body = post.getOutputStream()) {
            body.write(frame.getBytes(StandardCharsets.UTF_8));
        }
        try {
            assertThat(post.getResponseCode()).isEqualTo(200);
            return readUntilTheStreamEnds(post.getInputStream());
        } finally {
            post.disconnect();
        }
    }

    private static String readUntilTheStreamEnds(InputStream stream) throws IOException {
        ByteArrayOutputStream received = new ByteArrayOutputStream();
        try {
            pumpUntilTheStreamEnds(stream, received);
        } catch (SocketTimeoutException neverEnded) {
            throw new AssertionError(
                    "the response stream was still open after " + LEAK_DEADLINE
                            + " — its async context is leaked, not reclaimed. Received so far: "
                            + received.toString(StandardCharsets.UTF_8),
                    neverEnded);
        }
        return received.toString(StandardCharsets.UTF_8);
    }

    /** Reads to EOF. An async timeout closes without a final chunk, so a broken read ends it too. */
    private static void pumpUntilTheStreamEnds(InputStream stream, ByteArrayOutputStream into) throws IOException {
        byte[] buffer = new byte[8192];
        try {
            for (int read = stream.read(buffer); read != -1; read = stream.read(buffer)) {
                into.write(buffer, 0, read);
            }
        } catch (SocketTimeoutException neverEnded) {
            throw neverEnded; // Not an ending: each caller decides what a stalled read means.
        } catch (IOException endedAbruptly) {
            // Still an ending.
        }
    }

    private HttpURLConnection mcpConnection(String method, String token, String session) throws IOException {
        HttpURLConnection connection = (HttpURLConnection)
                URI.create("http://localhost:" + mcpPort + "/be/mcp").toURL().openConnection();
        connection.setRequestMethod(method);
        connection.setRequestProperty(HttpHeaders.AUTHORIZATION, "Bearer " + token);
        connection.setRequestProperty(HttpHeaders.ACCEPT, "application/json, text/event-stream");
        connection.setRequestProperty(SESSION_HEADER, session);
        connection.setConnectTimeout(5_000);
        return connection;
    }
}
