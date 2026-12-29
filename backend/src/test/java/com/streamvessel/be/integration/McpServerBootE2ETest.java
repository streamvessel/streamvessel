package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.token.McpScope;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * The MCP endpoint exists, sits inside McpSecurityConfig's matcher, and — the part a 401-only
 * test cannot show — carries the authenticated caller all the way into a tool body. The
 * streamable-HTTP transport is servlet-async and the bearer filter builds the SecurityContext
 * without persisting it, so a caller lost at that boundary would surface here and nowhere else.
 */
class McpServerBootE2ETest extends AbstractMcpToolE2ETest {

    @Test
    void theMcpEndpointRejectsAnAnonymousCallWithABearerChallenge() {
        given().contentType("application/json")
                .body("""
                        {"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}""")
                .when()
                .post("/mcp")
                .then()
                .statusCode(401)
                .header(HttpHeaders.WWW_AUTHENTICATE, bearerChallenge(""));
    }

    /**
     * Positive control for the 401 above: the server is mounted, {@code type=SYNC} contributes the
     * tool specs (an ASYNC misconfiguration would 404 or answer "Unknown tool"), and the caller's
     * identity reaches the tool body.
     */
    @Test
    void anAuthenticatedClientCompletesAToolCallAsTheTokensOwner() {
        Long userId = seedUser("mcp-boot@example.com");
        UUID ownConnection = seedConnection(userId, "boot-owned");
        UUID strangersConnection = seedConnection(seedUser("mcp-boot-other@example.com"), "other-owned");
        String minted = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(minted)) {
            McpSchema.InitializeResult initialized = client.initialize();
            assertThat(initialized.serverInfo().name()).isEqualTo("streamvessel-s3");

            List<String> toolNames = client.listTools().tools().stream()
                    .map(McpSchema.Tool::name)
                    .toList();
            assertThat(toolNames).contains("list_connections");

            McpSchema.CallToolResult result = client.callTool(
                    McpSchema.CallToolRequest.builder("list_connections").build());

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
            // This caller's own connection, not merely a non-empty result: an authentication
            // dropped at the async boundary still returns a 200 with a body.
            assertThat(textOf(result))
                    .contains(ownConnection.toString())
                    .doesNotContain(strangersConnection.toString());
        }
    }

    /**
     * Declaring a tool and serving one are different things: {@code McpToolReturnTypeTest} reads
     * what the source says, so {@code annotation-scanner.enabled=false} leaves that tier green
     * against a server serving no tools at all.
     *
     * <p>Exact set equality rather than {@code contains}: an EXTRA tool, contributed from outside
     * the scanned package, should force a human to look too.
     */
    @Test
    void theHandshakeAdvertisesToolsAndEveryDeclaredToolIsRegisteredOnTheWire() {
        Long userId = seedUser("mcp-inventory@example.com");
        String minted = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(minted)) {
            McpSchema.InitializeResult initialized = client.initialize();

            assertThat(initialized.capabilities().tools())
                    .as("a server that advertises no tools capability is one no client will call")
                    .isNotNull();
            List<McpSchema.Tool> tools = client.listTools().tools();
            assertThat(tools)
                    .extracting(McpSchema.Tool::name)
                    .containsExactlyInAnyOrder(
                            "list_connections",
                            "list_buckets",
                            "list_objects",
                            "find_objects",
                            "stat_prefix",
                            "get_object_metadata",
                            "read_object",
                            "create_download_link",
                            "create_download_links",
                            "write_object",
                            "create_upload_link",
                            "set_object_metadata",
                            "get_storage_class",
                            "set_storage_class",
                            "copy_object",
                            "move_object",
                            "copy_prefix",
                            "move_prefix",
                            "delete_object",
                            "delete_objects",
                            "delete_prefix",
                            "start_multipart_upload",
                            "presign_upload_parts",
                            "complete_multipart_upload",
                            "abort_multipart_upload",
                            "list_multipart_uploads",
                            "abort_unfinished_uploads",
                            "check_bucket_exposure",
                            "measure_bucket",
                            "get_bucket_versioning",
                            "list_object_versions",
                            "read_object_version",
                            "create_version_download_link",
                            "get_object_version_metadata",
                            "restore_object_version",
                            "undelete_objects",
                            "delete_object_version",
                            "list_connection_activity",
                            "compare_objects",
                            // Listed whatever the token's automations permission: a refusal that
                            // says what to change helps an agent, a hidden tool does not.
                            "list_automations",
                            "get_automation",
                            "list_automation_deliveries",
                            "list_automation_activity",
                            "list_approved_addresses",
                            "create_automation",
                            "update_automation",
                            "pause_automation",
                            "resume_automation",
                            "delete_automation",
                            "test_automation",
                            "reveal_automation_secret",
                            "rotate_automation_secret",
                            "set_automation_secret",
                            "set_automation_header",
                            "remove_automation_header",
                            "reveal_automation_header");
            // Equal, not merely non-blank: Spring AI falls back to the tool's name for a missing title.
            assertThat(tools).allSatisfy(tool -> {
                assertThat(tool.annotations())
                        .as("%s: annotations", tool.name())
                        .isNotNull();
                assertThat(tool.annotations().title())
                        .as("%s: annotations.title", tool.name())
                        .isNotBlank();
                assertThat(tool.title())
                        .as("%s: title", tool.name())
                        .isEqualTo(tool.annotations().title());
            });
        }
    }

    /**
     * The one wire assertion on what {@code list_connections} actually serializes. Elsewhere a
     * present UUID is all that is asserted, which a payload carrying the user's {@code secretKey}
     * beside it satisfies — and {@code McpToolReturnTypeTest}'s walk reads <em>declared types</em>,
     * so a mixin, an added getter or a wrapper type all evade it.
     *
     * <p>Exact field set rather than a forbidden-name list: the interesting failure is a field
     * nobody thought to forbid. It grew when MCP learned to reach shared connections — the model
     * needs to know whose a connection is, what it may do on it, and where it may operate — and again with
     * Azure: which storage it is, and what does not work there.
     */
    @Test
    void theConnectionListingCarriesTheNameAndNothingBeyondTheFieldsItDeclares() {
        Long userId = seedUser("mcp-connection-payload@example.com");
        UUID connection = seedConnection(userId, "payload-owned");
        String minted = mint(userId, McpScope.READ);

        String payload;
        try (McpSyncClient client = connect(minted)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(
                    McpSchema.CallToolRequest.builder("list_connections").build());

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
            payload = textOf(result);
        }

        JsonNode listed = new ObjectMapper().readTree(payload);
        assertThat(listed.size()).isEqualTo(1);
        assertThat(listed.get(0).propertyNames())
                .as("a field beyond these reached the model: %s", payload)
                .containsExactlyInAnyOrder(
                        "id",
                        "name",
                        "storageType",
                        "endpoint",
                        "bucketPath",
                        "owned",
                        "ownerEmail",
                        "allowed",
                        "limits");
        assertThat(listed.get(0).path("name").asString()).isEqualTo("payload-owned");
        assertThat(listed.get(0).path("id").asString()).isEqualTo(connection.toString());
        assertThat(payload)
                .as("the three names the entity and the REST DTO both carry")
                .doesNotContain("accessKey")
                .doesNotContain("secretKey")
                .doesNotContain("salt");
    }

    /**
     * A tool call is answered over SSE, so the container dispatches back once the stream ends. With
     * the SecurityContext left only in the holder that dispatch is denied after the body is
     * committed and the stream is cut short mid-chunk — which the SDK client hides.
     */
    @Test
    void aToolCallResponseStreamIsDeliveredCompletely() {
        Long userId = seedUser("mcp-async@example.com");
        UUID ownConnection = seedConnection(userId, "async-owned");
        UUID strangersConnection = seedConnection(seedUser("mcp-async-other@example.com"), "other-owned");
        String minted = mint(userId, McpScope.FULL);
        String token = minted;
        String sessionId = openSession(token);

        // asString() matters as much as the content: a stream cut short mid-chunk fails here.
        String body =
                jsonRpc(token, sessionId, """
                {"jsonrpc":"2.0","id":2,"method":"tools/call",\
                "params":{"name":"list_connections","arguments":{}}}""").then().statusCode(200).extract().asString();

        assertThat(body).contains(ownConnection.toString()).doesNotContain(strangersConnection.toString());
    }

    /**
     * The orientation a client gets at initialize, before it has called anything. Without it the
     * model learns the boundary only by hitting it, and learns the destructive tools apart from
     * the rest only by reading every description.
     */
    @Test
    void initializeCarriesTheServerInstructions() {
        Long userId = seedUser("mcp-instructions@example.com");
        String minted = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(minted)) {
            McpSchema.InitializeResult initialized = client.initialize();

            assertThat(initialized.instructions())
                    .as("restate spring.ai.mcp.server.* in the test properties, or this reads the "
                            + "Spring AI defaults rather than ours")
                    .isNotBlank()
                    .contains("list_connections")
                    .contains("delete_prefix")
                    .contains("abort_unfinished_uploads")
                    .contains("list_automations");
        }
    }
}
