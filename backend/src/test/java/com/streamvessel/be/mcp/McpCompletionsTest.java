package com.streamvessel.be.mcp;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.dto.McpConnection;
import com.streamvessel.be.mcp.tool.McpConnectionTools;
import java.util.List;
import java.util.UUID;
import java.util.stream.IntStream;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;

/** The values every completion surface shares, and the one rule behind them. */
class McpCompletionsTest {

    private final McpConnectionTools connectionTools = mock(McpConnectionTools.class);
    private final McpCallContext callContext = mock(McpCallContext.class);
    private final McpCompletions completions =
            new McpCompletions(connectionTools, callContext, McpTestProperties.defaults());

    private static final UUID ID = UUID.randomUUID();

    @Test
    void aConnectionResolvesByIdOrByName() {
        when(connectionTools.listConnections()).thenReturn(List.of(connection(ID, "store")));

        assertThat(completions.resolve(ID.toString())).contains(connection(ID, "store"));
        assertThat(completions.resolve("STORE")).contains(connection(ID, "store"));
        assertThat(completions.resolve("nope")).isEmpty();
        assertThat(completions.resolve(null)).isEmpty();
    }

    /**
     * Ambiguity and absence are told apart from one listing. Asking twice reads the account twice,
     * and two snapshots can disagree — a connection deleted between them turns "more than one is
     * named X" into "no connection called X", the one answer that says nothing about what to do.
     */
    @Test
    void tellingAmbiguityFromAbsenceCostsOneListing() {
        when(connectionTools.listConnections())
                .thenReturn(List.of(connection(UUID.randomUUID(), "twin"), connection(UUID.randomUUID(), "twin")));

        assertThat(completions.named("twin")).hasSize(2);
        assertThat(completions.resolve("twin")).isEmpty();

        verify(connectionTools, times(2)).listConnections();
    }

    /** An id that happens to be another connection's name resolves to neither, and `named` says
     *  why — the two predicates have to agree or the caller gets advice it cannot act on. */
    @Test
    void anIdThatIsAlsoAnotherConnectionsNameIsAmbiguousRatherThanMissing() {
        when(connectionTools.listConnections())
                .thenReturn(List.of(connection(ID, "real"), connection(UUID.randomUUID(), ID.toString())));

        assertThat(completions.named(ID.toString())).hasSize(2);
        assertThat(completions.resolve(ID.toString())).isEmpty();
    }

    /** The framework labels a bare list complete, so a capped answer has to say it is capped. */
    @Test
    void moreValuesThanOneAnswerCarriesReportsThatThereAreMore() {
        Stream<String> many =
                IntStream.rangeClosed(1, McpCompletions.MAX_VALUES + 1).mapToObj("key-%04d"::formatted);

        var result = completions.page(many);

        assertThat(result.values()).hasSize(McpCompletions.MAX_VALUES);
        assertThat(result.total()).isEqualTo(McpCompletions.MAX_VALUES + 1);
        assertThat(result.hasMore()).isTrue();
    }

    /** page() applies no prefix filter of its own: values a provider already narrowed must not be
     *  filtered again against text they no longer look like once encoded. */
    @Test
    void pageKeepsEveryValueItIsGivenWhereMatchingFiltersByWhatWasTyped() {
        assertThat(completions.page(Stream.of("r%C3%A9sum%C3%A9.txt")).values())
                .containsExactly("r%C3%A9sum%C3%A9.txt");
        assertThat(completions
                        .matching(Stream.of("r%C3%A9sum%C3%A9.txt"), "résumé")
                        .values())
                .isEmpty();
    }

    private static McpConnection connection(UUID id, String name) {
        return new McpConnection(id, name, "s3", "https://s3.invalid", null, true, null, List.of("LIST", "OPEN"), null);
    }
}
