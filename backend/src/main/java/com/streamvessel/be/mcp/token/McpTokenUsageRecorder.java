package com.streamvessel.be.mcp.token;

import java.time.Duration;
import java.time.Instant;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Writes {@code last_used_at}, throttled to one write per hour per token so routine tool calls
 * don't each cost a database write.
 *
 * <p>A separate bean, not a method on {@code McpTokenService}: a self-invoked
 * {@code @Transactional} method bypasses the proxy, leaving the save in whatever (possibly
 * read-only, possibly absent) transaction the caller had.
 */
@Component
@RequiredArgsConstructor
public class McpTokenUsageRecorder {

    private static final Duration RESOLUTION = Duration.ofHours(1);

    private final McpAccessTokenRepository repository;

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void recordUse(McpAccessToken token) {
        Instant now = Instant.now();
        if (token.getLastUsedAt() != null && token.getLastUsedAt().isAfter(now.minus(RESOLUTION))) {
            return;
        }
        // Re-read rather than save the detached argument, which would clobber a revocation
        // committed since it was loaded.
        repository.findById(token.getId()).ifPresent(fresh -> {
            fresh.setLastUsedAt(now);
            repository.save(fresh);
        });
    }
}
