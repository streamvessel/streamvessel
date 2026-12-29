package com.streamvessel.be.mcp.prompt;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpCompletions;
import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.McpTestProperties;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.dto.McpConnection;
import com.streamvessel.be.mcp.tool.McpConnectionTools;
import io.modelcontextprotocol.spec.McpSchema.CompleteRequest;
import io.modelcontextprotocol.spec.McpSchema.CompleteRequest.CompleteArgument;
import io.modelcontextprotocol.spec.McpSchema.CompleteRequest.CompleteContext;
import io.modelcontextprotocol.spec.McpSchema.CompleteResult.CompleteCompletion;
import io.modelcontextprotocol.spec.McpSchema.GetPromptResult;
import io.modelcontextprotocol.spec.McpSchema.PromptReference;
import io.modelcontextprotocol.spec.McpSchema.Role;
import io.modelcontextprotocol.spec.McpSchema.TextContent;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class McpPromptsTest {

    private final McpConnectionTools connectionTools = mock(McpConnectionTools.class);
    private final McpCallContext callContext = mock(McpCallContext.class);
    private final McpPrompts prompts = new McpPrompts(completionsWith(McpTestProperties.defaults()));

    private final UUID tokenId = UUID.randomUUID();

    @Test
    void completingTheConnectionArgumentOffersNamesSorted() {
        authenticated();
        when(connectionTools.listConnections())
                .thenReturn(List.of(connection("zulu", null), connection("alpha", null)));

        assertThat(complete("connection", "", null)).containsExactly("alpha", "zulu");
    }

    @Test
    void completingTheConnectionArgumentMatchesWhatWasTypedRegardlessOfCase() {
        authenticated();
        when(connectionTools.listConnections())
                .thenReturn(List.of(connection("Alpha-Store", null), connection("beta-store", null)));

        assertThat(complete("connection", "alpha", null)).containsExactly("Alpha-Store");
    }

    /**
     * The one authorization rule here: the values come from the tool, so a completion cannot name a
     * connection the token was never given. Asserted as "asks nothing else" rather than by seeding
     * a repository, because a second source is exactly the regression.
     */
    @Test
    void completionAsksTheListingToolAndNothingElse() {
        authenticated();
        when(connectionTools.listConnections()).thenReturn(List.of(connection("only", null)));

        assertThat(complete("connection", "", null)).containsExactly("only");
        verify(connectionTools).listConnections();
        verify(connectionTools, never()).listBuckets(any());
    }

    @Test
    void completingTheBucketArgumentUsesTheBucketOfTheConnectionAlreadyChosen() {
        authenticated();
        when(connectionTools.listConnections())
                .thenReturn(List.of(connection("scoped", "reports/quarterly/"), connection("other", "logs/")));

        assertThat(complete("bucket", "", "scoped")).containsExactly("reports");
    }

    /** Naming an unscoped connection's buckets costs a live ListBuckets, once per keystroke. */
    @Test
    void completingTheBucketArgumentOffersNothingForAnUnscopedConnection() {
        authenticated();
        when(connectionTools.listConnections()).thenReturn(List.of(connection("open", null)));

        assertThat(complete("bucket", "", "open")).isEmpty();
    }

    @Test
    void completingTheBucketArgumentOffersNothingWithoutAConnection() {
        authenticated();
        when(connectionTools.listConnections()).thenReturn(List.of(connection("scoped", "reports/quarterly/")));

        assertThat(complete("bucket", "", null)).isEmpty();
        assertThat(complete("bucket", "", "no-such-connection")).isEmpty();
    }

    @Test
    void anArgumentWithNothingToOfferCompletesToNothing() {
        authenticated();

        assertThat(complete("prefix", "", null)).isEmpty();
        verify(connectionTools, never()).listConnections();
    }

    /** A completion fires per keystroke and reads the database, so it spends the same budget a
     *  tool call does — otherwise it is a way around that ceiling. */
    @Test
    void aTokenOverItsRateCeilingCompletesToNothingRatherThanReadingAgain() {
        authenticated();
        McpPrompts limited = new McpPrompts(completionsWith(McpTestProperties.rate(1, 1, 4, Duration.ofMinutes(10))));
        when(connectionTools.listConnections()).thenReturn(List.of(connection("one", null)));

        assertThat(complete(limited, "connection", "", null)).containsExactly("one");
        assertThat(complete(limited, "connection", "", null)).isEmpty();

        verify(connectionTools).listConnections();
    }

    /** prefix is a declared argument, so every keystroke in that box arrives here. Charging for an
     *  answer that reads nothing spends a real allowance on a structurally empty result. */
    @Test
    void anArgumentThatReadsNothingSpendsNoBudget() {
        authenticated();
        McpPrompts limited = new McpPrompts(completionsWith(McpTestProperties.rate(1, 1, 4, Duration.ofMinutes(10))));
        when(connectionTools.listConnections()).thenReturn(List.of(connection("one", null)));

        complete(limited, "prefix", "log", null);
        complete(limited, "prefix", "logs", null);

        assertThat(complete(limited, "connection", "", null)).containsExactly("one");
    }

    /** The framework labels a bare List complete, so a truncated page would be presented as the
     *  whole answer. */
    @Test
    void moreValuesThanOneAnswerCarriesReportsThatThereAreMore() {
        authenticated();
        when(connectionTools.listConnections())
                .thenReturn(java.util.stream.IntStream.range(0, 150)
                        .mapToObj(i -> connection("conn-%03d".formatted(i), null))
                        .toList());

        CompleteCompletion result = completion(prompts, "connection", "", null);

        assertThat(result.values()).hasSize(100).first().isEqualTo("conn-000");
        assertThat(result.total()).isEqualTo(150);
        assertThat(result.hasMore()).isTrue();
    }

    @Test
    void anUnauthenticatedRequestCompletesToNothing() {
        when(callContext.tokenId()).thenReturn(null);

        assertThat(complete("connection", "", null)).isEmpty();
        verify(connectionTools, never()).listConnections();
    }

    /**
     * {@code @McpArg(required = true)} is advertised and enforced by nobody: Spring AI passes null
     * for an omitted argument. Left unguarded the destructive prompt renders "delete everything
     * under 'null'", and describe() NPEs before it gets that far.
     */
    @Test
    void theCleanupPromptRefusesAMissingOrBlankPrefixRatherThanPlanningAWholeBucketDelete() {
        assertThatThrownBy(() -> prompts.safeCleanup("conn", "bucket", null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("needs a prefix");
        assertThatThrownBy(() -> prompts.safeCleanup("conn", "bucket", ""))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("needs a prefix");
        assertThatThrownBy(() -> prompts.safeCleanup(null, "bucket", "logs/"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("needs a connection");
    }

    @Test
    void theAuditPromptSaysWholeBucketWhenNoPrefixIsGiven() {
        GetPromptResult result = prompts.auditPrefix("conn", "bucket", null);

        assertThat(result.description()).contains("the whole bucket");
        assertThat(result.messages()).singleElement().satisfies(message -> {
            assertThat(message.role()).isEqualTo(Role.USER);
            assertThat(((TextContent) message.content()).text())
                    .contains("bucket")
                    .doesNotContain("%s");
        });
    }

    private McpCompletions completionsWith(McpProperties properties) {
        return new McpCompletions(connectionTools, callContext, properties);
    }

    private void authenticated() {
        when(callContext.tokenId()).thenReturn(tokenId);
    }

    private List<String> complete(String argument, String typed, String connection) {
        return complete(prompts, argument, typed, connection);
    }

    private static List<String> complete(McpPrompts target, String argument, String typed, String connection) {
        return completion(target, argument, typed, connection).values();
    }

    private static CompleteCompletion completion(McpPrompts target, String argument, String typed, String connection) {
        CompleteContext context = connection == null ? null : new CompleteContext(Map.of("connection", connection));
        return target.completeSafeCleanup(new CompleteRequest(
                new PromptReference(null, "safe_cleanup", null), new CompleteArgument(argument, typed), null, context));
    }

    private static McpConnection connection(String name, String bucketPath) {
        return new McpConnection(
                UUID.randomUUID(),
                name,
                "s3",
                "https://s3.invalid",
                bucketPath,
                true,
                null,
                List.of("LIST", "OPEN"),
                null);
    }
}
