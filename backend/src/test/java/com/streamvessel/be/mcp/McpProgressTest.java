package com.streamvessel.be.mcp;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import io.modelcontextprotocol.spec.McpSchema;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import org.springframework.ai.mcp.annotation.context.McpSyncRequestContext;

/** What a prefix walk tells a client while it runs, and what it must not cost when nobody asked. */
class McpProgressTest {

    private final McpSyncRequestContext context = mock(McpSyncRequestContext.class);

    @Test
    void eachAdvanceReportsTheRunningTotalRatherThanTheStep() {
        withProgressToken("token-1");
        List<Double> sent = capturedProgress();

        McpProgress progress = McpProgress.of(context, "objects deleted");
        progress.advance(1000);
        progress.advance(400);

        assertThat(sent).containsExactly(1000.0, 1400.0);
    }

    /**
     * The whole reason this class exists rather than calling Spring AI directly: its context logs a
     * warning and drops the notification when there is no token, which once per page is a log line
     * for every client that never opted in.
     */
    @Test
    void aClientThatSentNoTokenIsNeverCalledAtAll() {
        withProgressToken(null);

        McpProgress.of(context, "objects deleted").advance(10);

        verify(context, never()).progress(any(Consumer.class));
    }

    /** Spring AI treats a blank token as unsupported and logs the same warning, so it is no token. */
    @Test
    void aBlankTokenCountsAsNoToken() {
        withProgressToken("  ");

        McpProgress.of(context, "objects deleted").advance(10);

        verify(context, never()).progress(any(Consumer.class));
    }

    @Test
    void aCallMadeOutsideTheTransportReportsNothingRatherThanFailing() {
        assertThatCode(() -> McpProgress.of(null, "objects deleted").advance(5)).doesNotThrowAnyException();
    }

    /**
     * The work is already done by the time this runs. A client that cannot be told about it must
     * not turn a finished delete into an error — the same rule the audit path follows.
     */
    @Test
    void aFailureTellingTheClientNeverFailsTheCall() {
        withProgressToken("token-1");
        doThrow(new IllegalStateException("stream closed")).when(context).progress(any(Consumer.class));

        assertThatCode(() -> McpProgress.of(context, "objects deleted").advance(5))
                .doesNotThrowAnyException();
    }

    private void withProgressToken(Object token) {
        McpSchema.CallToolRequest request = new McpSchema.CallToolRequest(
                "delete_prefix", Map.of(), token == null ? null : Map.of("progressToken", token));
        when(context.request()).thenReturn(request);
    }

    /** The progress values the spec consumer writes, in order. */
    private List<Double> capturedProgress() {
        List<Double> sent = new ArrayList<>();
        doAnswer(invocation -> {
                    Consumer<McpSyncRequestContext.ProgressSpec> spec = invocation.getArgument(0);
                    spec.accept(recordingSpec(sent));
                    return null;
                })
                .when(context)
                .progress(any(Consumer.class));
        return sent;
    }

    private static McpSyncRequestContext.ProgressSpec recordingSpec(List<Double> sent) {
        McpSyncRequestContext.ProgressSpec spec = mock(McpSyncRequestContext.ProgressSpec.class);
        when(spec.progress(any(Double.class))).thenAnswer(invocation -> {
            sent.add(invocation.getArgument(0));
            return spec;
        });
        when(spec.message(any())).thenReturn(spec);
        when(spec.total(any(Double.class))).thenReturn(spec);
        return spec;
    }
}
