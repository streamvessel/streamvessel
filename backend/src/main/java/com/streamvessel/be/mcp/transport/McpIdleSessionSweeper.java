package com.streamvessel.be.mcp.transport;

import java.lang.reflect.Method;
import java.util.concurrent.TimeUnit;
import lombok.extern.slf4j.Slf4j;
import org.springframework.ai.mcp.server.webmvc.transport.WebMvcStreamableServerTransportProvider;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.util.Assert;
import org.springframework.util.ReflectionUtils;

/**
 * Runs the transport's own idle-session eviction every minute, alongside the transport's schedule.
 * Upstream's schedule is a bare {@code Flux.interval} subscription that one exception ends for good,
 * and its sweep throws on a session deleted mid-sweep; a failed run here costs only that minute.
 * See docs/design-notes/mcp-server.md, Session lifetime.
 */
@Slf4j
@Component
class McpIdleSessionSweeper {

    static final Method EVICT_IDLE_SESSIONS =
            ReflectionUtils.findMethod(WebMvcStreamableServerTransportProvider.class, "evictIdleSessions");

    private final WebMvcStreamableServerTransportProvider transport;

    McpIdleSessionSweeper(WebMvcStreamableServerTransportProvider transport) {
        Assert.state(
                EVICT_IDLE_SESSIONS != null,
                "Spring AI's streamable transport no longer has evictIdleSessions(); "
                        + "revisit McpIdleSessionSweeper for this Spring AI version");
        ReflectionUtils.makeAccessible(EVICT_IDLE_SESSIONS);
        this.transport = transport;
    }

    @Scheduled(fixedDelay = 1, timeUnit = TimeUnit.MINUTES)
    void sweep() {
        try {
            ReflectionUtils.invokeMethod(EVICT_IDLE_SESSIONS, transport);
        } catch (RuntimeException e) {
            log.warn("Idle MCP session sweep failed, retrying next minute", e);
        }
    }
}
