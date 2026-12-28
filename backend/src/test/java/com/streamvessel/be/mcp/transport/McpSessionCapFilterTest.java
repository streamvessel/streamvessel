package com.streamvessel.be.mcp.transport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.TokenScopes;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockAsyncContext;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.core.context.SecurityContextHolder;

/**
 * The cap has two failure modes, and the second is the dangerous one: letting a token hold sessions
 * without bound leaves the leak in place, but refusing or cutting off a working client is a worse
 * bug than the one being fixed. So a full budget ends the token's least recently used idle session,
 * and never one with a request running or one still being created.
 *
 * Every test but the one about expiry runs on an hour's TTL, so a slow CI runner cannot age a slot
 * out underneath it.
 */
class McpSessionCapFilterTest {

    private static final Duration HOUR = Duration.ofHours(1);
    private static final UUID TOKEN = UUID.randomUUID();

    private final AtomicInteger sessionIds = new AtomicInteger();
    private final List<String> events = new CopyOnWriteArrayList<>();

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    /** ChatGPT's connector initializes before every call and never ends a session. */
    @Test
    void aClientThatNeverReusesItsSessionsIsNeverRefused() throws Exception {
        McpSessionCapFilter filter = filter(2, HOUR);
        authenticate(TOKEN);

        for (int call = 0; call < 6; call++) {
            assertThat(initializeStatus(filter)).as("initialize %d", call).isEqualTo(200);
        }
        assertThat(closed())
                .as("each session beyond the cap ends the oldest, in the transport as well")
                .containsExactly("session-1", "session-2", "session-3", "session-4");
    }

    @Test
    void theSessionEndedIsTheLeastRecentlyUsedOne() throws Exception {
        McpSessionCapFilter filter = filter(2, HOUR);
        authenticate(TOKEN);
        String first = initialize(filter);
        String second = initialize(filter);
        call(filter, first);

        initialize(filter);

        assertThat(closed())
                .as("the first session was used after the second was opened, so the second goes")
                .containsExactly(second);
    }

    /** The session the client loses is ended only once its replacement exists. */
    @Test
    void theEvictedSessionIsEndedOnlyOnceTheNewOneExists() throws Exception {
        McpSessionCapFilter filter = filter(1, HOUR);
        authenticate(TOKEN);
        String old = initialize(filter);

        initialize(filter);

        assertThat(events).containsSubsequence("created:session-2", "closed:" + old);
    }

    /** A malformed or refused session-less POST at the cap must not cost the client a session. */
    @Test
    void anInitializeThatFailsAtTheCapEndsNothing() throws Exception {
        McpSessionCapFilter filter = filter(1, HOUR);
        authenticate(TOKEN);
        initialize(filter);

        filter.doFilter(post(null), new MockHttpServletResponse(), mock(FilterChain.class));
        try {
            filter.doFilter(post(null), new MockHttpServletResponse(), (request, response) -> {
                throw new IllegalStateException("handler blew up");
            });
        } catch (IllegalStateException expected) {
            // The chain's failure is not this filter's to swallow.
        }

        assertThat(closed()).isEmpty();
    }

    @Test
    void aSessionWithARequestRunningIsNeverEnded() throws Exception {
        McpSessionCapFilter filter = filter(1, HOUR);
        authenticate(TOKEN);
        String busy = initialize(filter);
        int[] duringTheCall = new int[1];

        filter.doFilter(post(busy), new MockHttpServletResponse(), (request, response) -> {
            duringTheCall[0] = initializeStatus(filter);
        });

        assertThat(duringTheCall[0])
                .as("the only session is mid-call, so nothing can be ended")
                .isEqualTo(429);
        assertThat(closed()).isEmpty();
        assertThat(initializeStatus(filter))
                .as("once the call is over it can be")
                .isEqualTo(200);
        assertThat(closed()).containsExactly(busy);
    }

    /** A tool call answers over SSE after the filter returns; the stream is what is in flight. */
    @Test
    void aStreamingCallStaysInFlightUntilItsStreamEnds() throws Exception {
        McpSessionCapFilter filter = filter(1, HOUR);
        authenticate(TOKEN);
        String streaming = initialize(filter);
        MockHttpServletRequest call = post(streaming);
        call.setAsyncSupported(true);

        filter.doFilter(call, new MockHttpServletResponse(), (request, response) -> request.startAsync());

        assertThat(initializeStatus(filter)).as("the stream is still open").isEqualTo(429);
        ((MockAsyncContext) call.getAsyncContext()).complete();
        assertThat(initializeStatus(filter)).as("the stream has ended").isEqualTo(200);
        assertThat(closed()).containsExactly(streaming);
    }

    /** A session still being created has no id to end yet. */
    @Test
    void aSessionStillInitializingIsNeverEnded() throws Exception {
        McpSessionCapFilter filter = filter(1, HOUR);
        authenticate(TOKEN);
        MockHttpServletResponse refused = new MockHttpServletResponse();

        filter.doFilter(post(null), new MockHttpServletResponse(), (request, response) -> {
            filter.doFilter(post(null), refused, transportCreatingASession());
            ((HttpServletResponse) response).setHeader(McpSessionCapFilter.SESSION_HEADER, "session-slow");
        });

        assertThat(refused.getStatus()).isEqualTo(429);
        assertThat(refused.getContentAsString())
                .as("the client has to be able to tell a cap from a server failure, and to see it "
                        + "as a JSON-RPC error rather than a body the transport never sent")
                .contains("\"jsonrpc\":\"2.0\"")
                .contains("All 1 MCP sessions");
        assertThat(closed()).isEmpty();
    }

    /**
     * An idle session leaves the count but is not ended: a client holding only a listening stream,
     * or a person who pauses, keeps a working session.
     */
    @Test
    void anIdleSessionLeavesTheCountButIsNotEnded() throws Exception {
        Duration ttl = Duration.ofMillis(200);
        McpSessionCapFilter filter = filter(1, ttl);
        authenticate(TOKEN);
        initialize(filter);
        Thread.sleep(ttl.toMillis() * 3);

        assertThat(initializeStatus(filter)).isEqualTo(200);
        assertThat(closed()).as("the expired slot was freed, not evicted").isEmpty();
    }

    @Test
    void endingASessionFreesItsSlotImmediately() throws Exception {
        McpSessionCapFilter filter = filter(1, HOUR);
        authenticate(TOKEN);
        String session = initialize(filter);

        filter.doFilter(request("DELETE", session), new MockHttpServletResponse(), mock(FilterChain.class));
        initialize(filter);

        assertThat(closed())
                .as("the client ended its own session, so nothing is left for the cap to end")
                .isEmpty();
    }

    /** An `initialize` that the transport refuses answers without the session header. */
    @Test
    void aPostThatCreatesNoSessionSpendsNoSlot() throws Exception {
        McpSessionCapFilter filter = filter(1, HOUR);
        authenticate(TOKEN);

        filter.doFilter(post(null), new MockHttpServletResponse(), mock(FilterChain.class));
        initialize(filter);

        assertThat(closed()).isEmpty();
    }

    @Test
    void aPostWhoseHandlerThrowsSpendsNoSlot() throws Exception {
        McpSessionCapFilter filter = filter(1, HOUR);
        authenticate(TOKEN);
        FilterChain failing = (request, response) -> {
            throw new IllegalStateException("handler blew up");
        };

        try {
            filter.doFilter(post(null), new MockHttpServletResponse(), failing);
        } catch (IllegalStateException expected) {
            // The chain's failure is not this filter's to swallow; the slot is.
        }
        initialize(filter);

        assertThat(closed()).isEmpty();
    }

    @Test
    void oneTokenAtItsCapDoesNotEndAnothersSession() throws Exception {
        McpSessionCapFilter filter = filter(1, HOUR);
        authenticate(TOKEN);
        initialize(filter);

        authenticate(UUID.randomUUID());
        initialize(filter);

        assertThat(closed())
                .as("the budget is the token's own; a second token starts with a full one")
                .isEmpty();
    }

    /** A cap of 0 or an idle TTL of 0 would refuse everything or end everything, so neither starts. */
    @Test
    void aSettingThatWouldRefuseOrEndEverythingIsRejectedAtStartup() {
        assertThatThrownBy(() -> filter(0, HOUR)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> filter(1, Duration.ZERO)).isInstanceOf(IllegalArgumentException.class);
    }

    /** Nothing is tracked before the bearer filter has resolved a token, or the map could be
     *  filled with slots for credentials that do not exist. */
    @Test
    void anUnauthenticatedRequestIsPassedThroughUntracked() throws Exception {
        McpSessionCapFilter filter = filter(1, HOUR);
        FilterChain transport = mock(FilterChain.class);

        filter.doFilter(post(null), new MockHttpServletResponse(), transport);

        verify(transport).doFilter(any(), any());
    }

    private McpSessionCapFilter filter(int cap, Duration ttl) {
        return new McpSessionCapFilter(cap, ttl, (request, session) -> events.add("closed:" + session));
    }

    private List<String> closed() {
        return events.stream()
                .filter(event -> event.startsWith("closed:"))
                .map(event -> event.substring("closed:".length()))
                .toList();
    }

    private void call(McpSessionCapFilter filter, String session) throws Exception {
        filter.doFilter(post(session), new MockHttpServletResponse(), mock(FilterChain.class));
    }

    /** @return the id of the session the transport handed back */
    private String initialize(McpSessionCapFilter filter) throws Exception {
        MockHttpServletResponse response = new MockHttpServletResponse();
        filter.doFilter(post(null), response, transportCreatingASession());
        assertThat(response.getStatus()).isEqualTo(200);
        return response.getHeader(McpSessionCapFilter.SESSION_HEADER);
    }

    private int initializeStatus(McpSessionCapFilter filter) throws IOException, ServletException {
        MockHttpServletResponse response = new MockHttpServletResponse();
        filter.doFilter(post(null), response, transportCreatingASession());
        return response.getStatus();
    }

    /** Stands in for the transport's `initialize` branch: it names the session on the response. */
    private FilterChain transportCreatingASession() {
        return (request, response) -> {
            String session = "session-" + sessionIds.incrementAndGet();
            events.add("created:" + session);
            ((HttpServletResponse) response).setHeader(McpSessionCapFilter.SESSION_HEADER, session);
        };
    }

    private static MockHttpServletRequest post(String sessionId) {
        return request("POST", sessionId);
    }

    private static MockHttpServletRequest request(String method, String sessionId) {
        MockHttpServletRequest request = new MockHttpServletRequest(method, "/mcp");
        if (sessionId != null) {
            request.addHeader(McpSessionCapFilter.SESSION_HEADER, sessionId);
        }
        return request;
    }

    private static void authenticate(UUID tokenId) {
        var context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(
                new McpTokenAuthentication(1L, McpScope.READ.filePermissions(), tokenId, TokenScopes.UNRESTRICTED));
        SecurityContextHolder.setContext(context);
    }
}
