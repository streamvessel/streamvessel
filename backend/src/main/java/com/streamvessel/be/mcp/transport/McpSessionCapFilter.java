package com.streamvessel.be.mcp.transport;

import jakarta.servlet.AsyncEvent;
import jakarta.servlet.AsyncListener;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.util.Assert;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Bounds how many streamable-HTTP sessions one token may hold at once. A session is created
 * by exactly one request shape, a POST carrying no {@code Mcp-Session-Id} header, which the spec
 * reserves for {@code initialize}, so this recognises it without reading the body.
 *
 * A new session at the cap ends the token's least recently used idle one, in this count and in the
 * transport through {@link SessionCloser}, rather than being refused, and only once the new session
 * exists, so a failed {@code initialize} ends nothing. A session with a request in flight, or still
 * being created, is never ended, so a token whose every slot is busy is the one case refused. A slot also leaves the count after the idle TTL or on {@code DELETE /mcp}, but an
 * expired session is not ended here; the transport ends it later, after
 * {@code app.mcp.session.end-after-idle} (see {@link McpTransportConfig}). See
 * docs/design-notes/mcp-server.md, Session lifetime.
 *
 * Not a bean, for the same reason {@link McpTokenAuthenticationFilter} is not: Boot registers every
 * {@code Filter} bean into the main servlet chain. {@link McpSecurityConfig} constructs it inline,
 * after the bearer filter, or an unauthenticated caller could fill this map with slots for tokens
 * that do not exist.
 */
public class McpSessionCapFilter extends OncePerRequestFilter {

    static final String SESSION_HEADER = "Mcp-Session-Id";
    /** Marks a slot held while {@code initialize} runs, before the transport has named the session. */
    private static final String RESERVED = "reserving:";

    private final int maxSessionsPerToken;
    private final Duration idleTtl;
    private final SessionCloser closer;
    /** Per token: slot id (a session id, or a reservation) to its use. */
    private final Map<UUID, Map<String, Slot>> slotsByToken = new ConcurrentHashMap<>();

    public McpSessionCapFilter(int maxSessionsPerToken, Duration idleTtl, SessionCloser closer) {
        Assert.isTrue(maxSessionsPerToken >= 1, "app.mcp.session.max-per-token must be at least 1");
        Assert.isTrue(idleTtl.isPositive(), "app.mcp.session.idle-ttl must be positive");
        this.maxSessionsPerToken = maxSessionsPerToken;
        this.idleTtl = idleTtl;
        this.closer = closer;
    }

    /** Ends a session in the transport, as a {@code DELETE /mcp} naming it would. */
    @FunctionalInterface
    public interface SessionCloser {
        void close(HttpServletRequest current, String sessionId);
    }

    /** When a slot was last used, in nanos, and how many of its requests are running. */
    private static final class Slot {
        long lastUsed = System.nanoTime();
        int inFlight;

        boolean idleSince(long deadline) {
            return inFlight == 0 && lastUsed - deadline < 0;
        }
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
            throws ServletException, IOException {
        UUID tokenId = authenticatedTokenId();
        String sessionId = request.getHeader(SESSION_HEADER);
        if (tokenId == null) {
            // Anonymous, or some other authentication: nothing to budget, and the chain still 401s.
            filterChain.doFilter(request, response);
            return;
        }
        if (sessionId != null) {
            begin(tokenId, sessionId);
            try {
                filterChain.doFilter(request, response);
            } finally {
                if (HttpMethod.DELETE.matches(request.getMethod())) {
                    release(tokenId, sessionId);
                } else if (request.isAsyncStarted()) {
                    // A tool call or listening stream answers over SSE after this returns, and
                    // stays in flight until the stream ends.
                    request.getAsyncContext().addListener(new FinishOnce(() -> finish(tokenId, sessionId)));
                } else {
                    finish(tokenId, sessionId);
                }
            }
            return;
        }
        if (!HttpMethod.POST.matches(request.getMethod())) {
            filterChain.doFilter(request, response);
            return;
        }

        String reservation = reserve(tokenId);
        if (reservation == null) {
            refuse(response);
            return;
        }
        boolean named = false;
        try {
            filterChain.doFilter(request, response);
            String created = response.getHeader(SESSION_HEADER);
            if (created != null) {
                String evicted = name(tokenId, reservation, created);
                named = true;
                if (evicted != null) {
                    closer.close(request, evicted);
                }
            }
        } finally {
            // A POST that created no session (a refused or malformed frame, or one that threw)
            // must not spend a slot until the TTL releases it, nor have cost another session.
            if (!named) {
                release(tokenId, reservation);
            }
        }
    }

    private static UUID authenticatedTokenId() {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        return authentication instanceof McpTokenAuthentication token ? token.getTokenId() : null;
    }

    /**
     * Granted while the token is below its cap or holds a session that could be evicted; the eviction
     * itself waits for the new session to exist (see {@link #name}).
     *
     * @return the reservation to name once the session exists, or null when every slot is busy
     */
    private String reserve(UUID tokenId) {
        // Every token is swept, not just this one: a client that stops calling would otherwise leave
        // its expired slots behind, and this map would grow with the tokens that ever connected.
        slotsByToken.keySet().forEach(token -> slotsByToken.computeIfPresent(token, (t, slots) -> live(slots)));

        String reservation = RESERVED + UUID.randomUUID();
        Map<String, Slot> slots = slotsByToken.compute(tokenId, (token, existing) -> {
            Map<String, Slot> held = existing == null ? new HashMap<>() : existing;
            live(held);
            if (held.size() >= maxSessionsPerToken && leastRecentlyUsedIdleSession(held) == null) {
                return held.isEmpty() ? null : held;
            }
            held.put(reservation, new Slot());
            return held;
        });
        return slots != null && slots.containsKey(reservation) ? reservation : null;
    }

    /** A named session with nothing running: one being created or in use is never ended. */
    private static String leastRecentlyUsedIdleSession(Map<String, Slot> slots) {
        String oldest = null;
        long oldestUse = 0;
        for (Map.Entry<String, Slot> slot : slots.entrySet()) {
            if (slot.getKey().startsWith(RESERVED) || slot.getValue().inFlight > 0) {
                continue;
            }
            if (oldest == null || slot.getValue().lastUsed - oldestUse < 0) {
                oldest = slot.getKey();
                oldestUse = slot.getValue().lastUsed;
            }
        }
        return oldest;
    }

    /**
     * Turns the reservation into the session, then brings the token back within its cap.
     *
     * @return the session evicted to make room, to be ended in the transport, or null
     */
    private String name(UUID tokenId, String reservation, String sessionId) {
        String[] evicted = new String[1];
        slotsByToken.computeIfPresent(tokenId, (token, slots) -> {
            if (slots.remove(reservation) != null) {
                slots.put(sessionId, new Slot());
            }
            if (slots.size() > maxSessionsPerToken) {
                Slot created = slots.remove(sessionId);
                evicted[0] = leastRecentlyUsedIdleSession(slots);
                if (evicted[0] != null) {
                    slots.remove(evicted[0]);
                }
                if (created != null) {
                    slots.put(sessionId, created);
                }
            }
            return slots.isEmpty() ? null : slots;
        });
        return evicted[0];
    }

    /** Marks a tracked session in use; an untracked session id is left untracked. */
    private void begin(UUID tokenId, String sessionId) {
        slotsByToken.computeIfPresent(tokenId, (token, slots) -> {
            Slot slot = slots.get(sessionId);
            if (slot != null) {
                slot.inFlight++;
                slot.lastUsed = System.nanoTime();
            }
            return slots;
        });
    }

    private void finish(UUID tokenId, String sessionId) {
        slotsByToken.computeIfPresent(tokenId, (token, slots) -> {
            Slot slot = slots.get(sessionId);
            if (slot != null && slot.inFlight > 0) {
                slot.inFlight--;
                slot.lastUsed = System.nanoTime();
            }
            return slots;
        });
    }

    private void release(UUID tokenId, String slotId) {
        slotsByToken.computeIfPresent(tokenId, (token, slots) -> {
            slots.remove(slotId);
            return slots.isEmpty() ? null : slots;
        });
    }

    /** @return the token's slots without the idle expired ones, or null when none are left */
    private Map<String, Slot> live(Map<String, Slot> slots) {
        long deadline = System.nanoTime() - idleTtl.toNanos();
        slots.values().removeIf(slot -> slot.idleSince(deadline));
        return slots.isEmpty() ? null : slots;
    }

    /** Runs once, whichever way the stream ends. */
    private static final class FinishOnce implements AsyncListener {

        private final AtomicBoolean done = new AtomicBoolean();
        private final Runnable finish;

        FinishOnce(Runnable finish) {
            this.finish = finish;
        }

        private void end() {
            if (done.compareAndSet(false, true)) {
                finish.run();
            }
        }

        @Override
        public void onComplete(AsyncEvent event) {
            end();
        }

        @Override
        public void onTimeout(AsyncEvent event) {
            end();
        }

        @Override
        public void onError(AsyncEvent event) {
            end();
        }

        @Override
        public void onStartAsync(AsyncEvent event) {}
    }

    private void refuse(HttpServletResponse response) throws IOException {
        response.setStatus(HttpStatus.TOO_MANY_REQUESTS.value());
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        // id null: the request id lives in a body this filter deliberately does not read.
        response.getWriter().write(("""
                {"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":\
                "All %d MCP sessions of this token are busy. Retry once one of them has \
                finished its request."}}""").formatted(maxSessionsPerToken));
    }
}
