package com.streamvessel.be.mcp.oauth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.audit.AuditLogWriter;
import com.streamvessel.be.mcp.token.McpTokenService;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.service.UserService;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** What a removal leaves behind when its cleanup fails; the happy paths run in McpOAuthFlowTest. */
class TrustedRedirectUrisTest {

    private static final Long USER = 7L;
    private static final String URI = "https://my-agent.example/oauth/callback";
    private static final Instant ADDED = Instant.parse("2026-11-03T10:15:00Z");

    private final McpTrustedRedirectUriRepository rows = mock(McpTrustedRedirectUriRepository.class);
    private final McpOAuthAuthorizationRepository authorizations = mock(McpOAuthAuthorizationRepository.class);
    private final McpTokenService tokens = mock(McpTokenService.class);
    private final AuditLogWriter audit = mock(AuditLogWriter.class);
    private final TrustedRedirectUris trusted = new TrustedRedirectUris(
            rows,
            authorizations,
            tokens,
            mock(UserService.class),
            mock(UserRepository.class),
            audit,
            mock(TrustedRedirectUriMailer.class),
            new TransactionTemplate(mock(PlatformTransactionManager.class)),
            Clock.systemUTC());

    private final UUID id = UUID.randomUUID();

    private McpTrustedRedirectUri stored() {
        McpTrustedRedirectUri row = new McpTrustedRedirectUri();
        row.setId(id);
        row.setUserId(USER);
        row.setUri(URI);
        row.setCreatedAt(ADDED);
        when(rows.findByIdAndUserId(id, USER)).thenReturn(Optional.of(row));
        return row;
    }

    @Test
    void aFailedCleanupPutsTheUriBackSoTheUserCanRemoveItAgain() {
        McpTrustedRedirectUri row = stored();
        UUID grant = UUID.randomUUID();
        when(authorizations.findGrantIdsByUserAndRedirect(USER, URI)).thenReturn(List.of(grant));
        QueryTimeoutException failure = new QueryTimeoutException("pool timeout");
        when(tokens.revoke(USER, grant)).thenThrow(failure);

        assertThatThrownBy(() -> trusted.remove(USER, id)).isSameAs(failure);

        verify(rows).delete(row);
        ArgumentCaptor<McpTrustedRedirectUri> restored = ArgumentCaptor.forClass(McpTrustedRedirectUri.class);
        verify(rows).saveAndFlush(restored.capture());
        assertThat(restored.getValue().getUserId()).isEqualTo(USER);
        assertThat(restored.getValue().getUri()).isEqualTo(URI);
        assertThat(restored.getValue().getCreatedAt()).isEqualTo(ADDED);
        // Not recorded as removed: it is not.
        verify(audit, never()).write(any());
    }

    @Test
    void aRestoreThatAlsoFailsStillReportsTheFirstFailure() {
        stored();
        QueryTimeoutException failure = new QueryTimeoutException("pool timeout");
        when(authorizations.deleteUnexchangedByUserAndRedirect(USER, URI)).thenThrow(failure);
        when(rows.saveAndFlush(any())).thenThrow(new QueryTimeoutException("still down"));

        assertThatThrownBy(() -> trusted.remove(USER, id))
                .isSameAs(failure)
                .satisfies(e -> assertThat(e.getSuppressed()).hasSize(1));
    }

    @Test
    void aCleanRemovalRevokesAndKeepsTheRowGone() {
        stored();
        UUID grant = UUID.randomUUID();
        when(authorizations.findGrantIdsByUserAndRedirect(USER, URI)).thenReturn(List.of(grant));

        assertThat(trusted.remove(USER, id)).isTrue();

        verify(authorizations).deleteUnexchangedByUserAndRedirect(USER, URI);
        verify(tokens).revoke(eq(USER), eq(grant));
        verify(rows, never()).saveAndFlush(any());
    }
}
