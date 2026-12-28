package com.streamvessel.be.mcp.transport;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import jakarta.servlet.AsyncContext;
import jakarta.servlet.FilterChain;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.junit.jupiter.api.Test;

/**
 * The cap the e2e suite proves end to end, at the two boundaries it cannot reach: a chain that
 * fails after the stream opened, and a stream that finishes between the check and the call.
 */
class McpResponseStreamTimeoutFilterTest {

    private final McpResponseStreamTimeoutFilter filter = new McpResponseStreamTimeoutFilter();
    private final HttpServletRequest request = mock(HttpServletRequest.class);
    private final HttpServletResponse response = mock(HttpServletResponse.class);
    private final AsyncContext asyncContext = mock(AsyncContext.class);
    private final FilterChain chain = mock(FilterChain.class);

    @Test
    void aPostThatLeftAStreamOpenIsCapped() throws Exception {
        streamOpenedBy("POST");

        filter.doFilter(request, response, chain);

        verify(asyncContext).setTimeout(McpResponseStreamTimeoutFilter.TIMEOUT.toMillis());
    }

    /** GET /mcp is refused before the transport today; if it is ever served again, it is a listening
     *  stream and is supposed to outlive the request. */
    @Test
    void aGetStreamIsLeftUncapped() throws Exception {
        streamOpenedBy("GET");

        filter.doFilter(request, response, chain);

        verify(asyncContext, never()).setTimeout(anyLong());
    }

    @Test
    void aPostThatNeverWentAsyncHasNothingToCap() throws Exception {
        when(request.getMethod()).thenReturn("POST");
        when(request.isAsyncStarted()).thenReturn(false);

        filter.doFilter(request, response, chain);

        verify(request, never()).getAsyncContext();
    }

    /** A handler that starts the stream and then throws leaves it on the transport's timeout of 0
     *  — the leak this filter bounds, arriving by the one route a return-path cap would skip. */
    @Test
    void aStreamLeftOpenByAFailingChainIsStillCapped() throws Exception {
        streamOpenedBy("POST");
        doThrow(new IOException("handler blew up after starting the stream"))
                .when(chain)
                .doFilter(any(), any());

        assertThatThrownBy(() -> filter.doFilter(request, response, chain))
                .isInstanceOf(IOException.class)
                .hasMessage("handler blew up after starting the stream");

        verify(asyncContext).setTimeout(McpResponseStreamTimeoutFilter.TIMEOUT.toMillis());
    }

    /** {@code isAsyncStarted()} and {@code getAsyncContext()} are two reads of a state the SDK's
     *  own scheduler can complete in between; there is then nothing left to reclaim. */
    @Test
    void aStreamThatCompletedBetweenTheCheckAndTheCallIsNotAFailure() throws Exception {
        when(request.getMethod()).thenReturn("POST");
        when(request.isAsyncStarted()).thenReturn(true);
        when(request.getAsyncContext()).thenThrow(new IllegalStateException("not in async mode"));

        assertThatCode(() -> filter.doFilter(request, response, chain)).doesNotThrowAnyException();
    }

    private void streamOpenedBy(String method) {
        when(request.getMethod()).thenReturn(method);
        when(request.isAsyncStarted()).thenReturn(true);
        when(request.getAsyncContext()).thenReturn(asyncContext);
    }
}
