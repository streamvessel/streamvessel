package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.token.McpScope;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * The prompts and their argument completions, over the real transport. The server advertised both
 * capabilities and served neither, so a conformant client's {@code completion/complete} had no
 * handler to reach — and un-advertising is not an option, since {@code mcp-core} registers request
 * handlers only for advertised capabilities.
 */
class McpPromptsE2ETest extends AbstractMcpToolE2ETest {

    private static final String PROMPT = "safe_cleanup";

    @Test
    void theServerServesThePromptsItAdvertises() {
        String token = mint(seedUser("mcp-prompts-list-owner@example.com"), McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            McpSchema.InitializeResult initialized = client.initialize();
            assertThat(initialized.capabilities().prompts())
                    .as("a capability advertised with nothing behind it is the bug this fixes")
                    .isNotNull();

            assertThat(client.listPrompts().prompts())
                    .extracting(McpSchema.Prompt::name)
                    .containsExactlyInAnyOrder("audit_prefix", "safe_cleanup", "summarise_bucket");
        }
    }

    /**
     * The prompt is a plan for the model, so its content is the assertion: a cleanup that does not
     * put the confirmation before the delete is worse than no prompt at all.
     */
    @Test
    void theCleanupPromptTellsTheModelToConfirmBeforeItDeletes() {
        Long userId = seedUser("mcp-prompt-get@example.com");
        seedConnection(userId, "prompt-get-owned");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.GetPromptResult result = client.getPrompt(new McpSchema.GetPromptRequest(
                    PROMPT, Map.of("connection", "prompt-get-owned", "bucket", "b", "prefix", "old-logs/")));

            assertThat(result.messages()).singleElement().satisfies(message -> {
                assertThat(message.role()).isEqualTo(McpSchema.Role.USER);
                String text = ((McpSchema.TextContent) message.content()).text();
                assertThat(text)
                        .contains("old-logs/")
                        .contains("prompt-get-owned")
                        .contains("ASK THE USER TO CONFIRM")
                        .contains("old-logs-archive/")
                        .doesNotContain("%s");
            });
        }
    }

    /**
     * The whole authorization story: values come from list_connections and nowhere else, so a
     * completion cannot name a connection the token was never given.
     */
    @Test
    void completionNeverNamesAConnectionTheTokenCannotReach() {
        Long strangerId = seedUser("mcp-complete-stranger@example.com");
        seedConnection(strangerId, "not-yours");

        Long userId = seedUser("mcp-complete-mine@example.com");
        UUID mine = seedConnection(userId, "mine");
        seedConnection(userId, "also-mine");
        String scopedToOne = mintScoped(userId, McpScope.READ.filePermissions(), McpTestAccess.scope(mine, "", ""));

        try (McpSyncClient client = connect(scopedToOne)) {
            client.initialize();

            assertThat(completions(client, "connection", "", null))
                    .as("a token scoped to one connection must not learn the others exist")
                    .containsExactly("mine");
        }
    }

    /** A reference with nothing registered must be a JSON-RPC error, never an HTTP 500. */
    @Test
    void completingAnUnknownPromptIsARefusalRatherThanAServerError() {
        String token = mint(seedUser("mcp-complete-unknown@example.com"), McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            assertThatThrownBy(() -> client.completeCompletion(new McpSchema.CompleteRequest(
                            new McpSchema.PromptReference(null, "no_such_prompt", null),
                            new McpSchema.CompleteRequest.CompleteArgument("connection", ""),
                            null,
                            null)))
                    .hasMessageNotContaining("Internal Server Error")
                    .hasMessageNotContaining("500");
        }
    }

    private List<String> completions(McpSyncClient client, String argument, String typed, String connection) {
        McpSchema.CompleteRequest.CompleteContext context = connection == null
                ? null
                : new McpSchema.CompleteRequest.CompleteContext(Map.of("connection", connection));
        return client.completeCompletion(new McpSchema.CompleteRequest(
                        new McpSchema.PromptReference(null, PROMPT, null),
                        new McpSchema.CompleteRequest.CompleteArgument(argument, typed),
                        null,
                        context))
                .completion()
                .values();
    }
}
