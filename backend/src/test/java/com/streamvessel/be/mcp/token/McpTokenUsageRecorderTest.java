package com.streamvessel.be.mcp.token;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class McpTokenUsageRecorderTest {

    private final McpAccessTokenRepository repository = mock(McpAccessTokenRepository.class);
    private final McpTokenUsageRecorder recorder = new McpTokenUsageRecorder(repository);

    @Test
    void doesNotWriteLastUsedAtWhenItWasTouchedRecently() {
        McpAccessToken token = tokenWith(t -> t.setLastUsedAt(Instant.now().minus(5, ChronoUnit.MINUTES)));

        recorder.recordUse(token);

        verify(repository, never()).save(any());
    }

    @Test
    void writesLastUsedAtWhenItIsStale() {
        McpAccessToken token = tokenWith(t -> t.setLastUsedAt(Instant.now().minus(2, ChronoUnit.HOURS)));
        when(repository.findById(token.getId())).thenReturn(Optional.of(token));

        recorder.recordUse(token);

        verify(repository).save(token);
        assertThat(token.getLastUsedAt()).isAfter(Instant.now().minus(1, ChronoUnit.MINUTES));
    }

    @Test
    void writesLastUsedAtWhenItWasNeverUsed() {
        McpAccessToken token = tokenWith(t -> {});
        when(repository.findById(token.getId())).thenReturn(Optional.of(token));

        recorder.recordUse(token);

        verify(repository).save(token);
    }

    /**
     * Saving the detached {@code token} argument would {@code merge()} every column from the
     * caller's stale snapshot back onto the row — including a null {@code revokedAt} — silently
     * un-revoking a token that was revoked between read and write. Must save {@code fresh}.
     */
    @Test
    void savesTheFreshlyReReadEntityNotTheDetachedArgument() {
        McpAccessToken detached = tokenWith(t -> t.setLastUsedAt(Instant.now().minus(2, ChronoUnit.HOURS)));
        McpAccessToken fresh = tokenWith(t -> {
            t.setId(detached.getId());
            t.setRevokedAt(Instant.now().minus(1, ChronoUnit.MINUTES));
        });
        when(repository.findById(detached.getId())).thenReturn(Optional.of(fresh));

        recorder.recordUse(detached);

        ArgumentCaptor<McpAccessToken> captor = ArgumentCaptor.forClass(McpAccessToken.class);
        verify(repository).save(captor.capture());
        assertThat(captor.getValue()).isSameAs(fresh);
    }

    /** The token can be deleted between verify() and this write — no row, nothing to stamp. */
    @Test
    void doesNothingWhenTheTokenNoLongerExists() {
        McpAccessToken token = tokenWith(t -> {});
        when(repository.findById(token.getId())).thenReturn(Optional.empty());

        recorder.recordUse(token);

        verify(repository, never()).save(any());
    }

    private McpAccessToken tokenWith(java.util.function.Consumer<McpAccessToken> customizer) {
        McpAccessToken token = new McpAccessToken();
        token.setId(UUID.randomUUID());
        token.setUserId(7L);
        token.setFilePermissions(McpScope.READ.filePermissions());
        token.setCreatedAt(Instant.now());
        customizer.accept(token);
        return token;
    }
}
