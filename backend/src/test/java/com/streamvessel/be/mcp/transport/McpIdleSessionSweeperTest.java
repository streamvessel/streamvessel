package com.streamvessel.be.mcp.transport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import io.modelcontextprotocol.json.jackson3.JacksonMcpJsonMapper;
import io.modelcontextprotocol.spec.McpStreamableServerSession;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.ai.mcp.server.webmvc.transport.WebMvcStreamableServerTransportProvider;
import reactor.core.publisher.Mono;
import tools.jackson.databind.json.JsonMapper;

class McpIdleSessionSweeperTest {

    /** Far longer than any test, so upstream's own schedule never fires while one runs. */
    private static final Duration TIMEOUT = Duration.ofHours(1);

    private final WebMvcStreamableServerTransportProvider transport = WebMvcStreamableServerTransportProvider.builder()
            .jsonMapper(new JacksonMcpJsonMapper(JsonMapper.builder().build()))
            .sessionIdleTimeout(TIMEOUT)
            .build();
    private final McpIdleSessionSweeper sweeper = new McpIdleSessionSweeper(transport);

    @AfterEach
    void stopSchedulers() {
        transport.closeGracefully().block(Duration.ofSeconds(5));
    }

    @Test
    void upstreamsSweepThrowsOnASessionDeletedMidSweep() throws Exception {
        orphanedLastAccess();

        assertThatThrownBy(() -> McpIdleSessionSweeper.EVICT_IDLE_SESSIONS.invoke(transport))
                .as("control: if upstream now survives this, its own schedule is safe and this sweeper can go")
                .isInstanceOf(InvocationTargetException.class)
                .cause()
                .isInstanceOf(NullPointerException.class);
    }

    @Test
    void aFailedSweepIsContainedAndTheNextOneStillEvictsOnlyTheIdleSessions() throws Exception {
        orphanedLastAccess();

        assertThatCode(sweeper::sweep)
                .as("an exception escaping here would surface in Spring's scheduler on every tick")
                .doesNotThrowAnyException();
        assertThat(lastAccessTimes()).as("the sweep reached the orphaned entry").isEmpty();

        McpStreamableServerSession stale = session("stale", TIMEOUT.multipliedBy(2));
        session("fresh", Duration.ZERO);
        sweeper.sweep();

        verify(stale).closeGracefully();
        assertThat(sessions()).containsOnlyKeys("fresh");
        assertThat(lastAccessTimes()).containsOnlyKeys("fresh");
    }

    /**
     * An expired last-access entry with no session behind it: what a sweep still iterates over after a
     * concurrent DELETE, or a concurrent sweep, removed the session.
     */
    private void orphanedLastAccess() throws Exception {
        lastAccessTimes().put("deleted-mid-sweep", Instant.now().minus(TIMEOUT.multipliedBy(2)));
    }

    private McpStreamableServerSession session(String id, Duration idleFor) throws Exception {
        McpStreamableServerSession session = mock(McpStreamableServerSession.class);
        when(session.closeGracefully()).thenReturn(Mono.empty());
        sessions().put(id, session);
        lastAccessTimes().put(id, Instant.now().minus(idleFor));
        return session;
    }

    @SuppressWarnings("unchecked")
    private Map<String, McpStreamableServerSession> sessions() throws Exception {
        return (Map<String, McpStreamableServerSession>) field("sessions");
    }

    @SuppressWarnings("unchecked")
    private Map<String, Instant> lastAccessTimes() throws Exception {
        return (Map<String, Instant>) field("sessionLastAccessTimes");
    }

    private Object field(String name) throws Exception {
        Field field = WebMvcStreamableServerTransportProvider.class.getDeclaredField(name);
        field.setAccessible(true);
        return field.get(transport);
    }
}
