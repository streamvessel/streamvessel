package com.streamvessel.be.ingest;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.util.Sha256;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.dao.DataAccessResourceFailureException;

class LogAgentTokenServiceTest {

    private static final Instant NOW = Instant.parse("2026-10-20T12:00:00Z");
    private static final String SECRET = "svas_correct-secret";

    private final LogAgentRepository agents = mock(LogAgentRepository.class);
    private final LogAgentSecretRepository secrets = mock(LogAgentSecretRepository.class);
    private final LogAgentAccessTokenRepository tokens = mock(LogAgentAccessTokenRepository.class);
    private final LogAgentTokenService service =
            new LogAgentTokenService(agents, secrets, tokens, Clock.fixed(NOW, ZoneOffset.UTC));

    private final LogAgent agent = agent();

    private static LogAgent agent() {
        LogAgent agent = new LogAgent();
        agent.setId(UUID.randomUUID());
        agent.setClientId("sva_client");
        return agent;
    }

    private LogAgentSecret secret(String plaintext, Instant expiresAt) {
        LogAgentSecret secret = new LogAgentSecret();
        secret.setId(UUID.randomUUID());
        secret.setAgentId(agent.getId());
        secret.setSecretHash(Sha256.hex(plaintext));
        secret.setExpiresAt(expiresAt);
        return secret;
    }

    private void agentHolds(LogAgentSecret... held) {
        when(agents.findByClientId("sva_client")).thenReturn(Optional.of(agent));
        when(secrets.findByAgentId(agent.getId())).thenReturn(List.of(held));
    }

    @Test
    void aLiveSecretMintsANineHundredSecondTokenStoredOnlyByHash() {
        LogAgentSecret live = secret(SECRET, null);
        agentHolds(secret("svas_other", null), live);

        var issued = service.issue("sva_client", SECRET).token().orElseThrow();

        assertThat(issued.plaintext()).startsWith("svla_");
        assertThat(issued.expiresInSeconds()).isEqualTo(900);
        ArgumentCaptor<LogAgentAccessToken> saved = ArgumentCaptor.forClass(LogAgentAccessToken.class);
        verify(tokens).save(saved.capture());
        assertThat(saved.getValue().getTokenHash()).isEqualTo(Sha256.hex(issued.plaintext()));
        assertThat(saved.getValue().getSecretId()).isEqualTo(live.getId());
        assertThat(saved.getValue().getExpiresAt()).isEqualTo(NOW.plusSeconds(900));
        assertThat(issued.toString()).doesNotContain(issued.plaintext());
    }

    @Test
    void aWrongSecretIsInvalidClient() {
        agentHolds(secret(SECRET, null));

        var issue = service.issue("sva_client", "svas_wrong");
        assertThat(issue.token()).isEmpty();
        // A real client id: the controller counts this failure against it.
        assertThat(issue.knownClient()).isTrue();
        verify(tokens, never()).save(any());
    }

    @Test
    void anExpiredSecretIsInvalidClient() {
        agentHolds(secret(SECRET, NOW.minusSeconds(1)));

        assertThat(service.issue("sva_client", SECRET).token()).isEmpty();
    }

    @Test
    void aRevokedAgentIsInvalidClientEvenWithTheRightSecret() {
        agent.setRevokedAt(NOW.minusSeconds(60));
        agentHolds(secret(SECRET, null));

        assertThat(service.issue("sva_client", SECRET).token()).isEmpty();
    }

    @Test
    void anUnknownClientIsInvalidClient() {
        when(agents.findByClientId("sva_nobody")).thenReturn(Optional.empty());

        var issue = service.issue("sva_nobody", SECRET);
        assertThat(issue.token()).isEmpty();
        // Not counted: invented client ids must not be able to fill the failure limiter.
        assertThat(issue.knownClient()).isFalse();
    }

    @Test
    void aFailedPurgeDoesNotCostTheAgentItsToken() {
        agentHolds(secret(SECRET, null));
        when(tokens.deleteExpiredBefore(any(), anyInt())).thenThrow(new DataAccessResourceFailureException("down"));

        assertThat(service.issue("sva_client", SECRET).token()).isPresent();
    }

    /** Expiry and a deleted secret are the query's to decide; the agent comes back revoked or not. */
    @Test
    void verifyHandsBackTheTokensAgentAsOfNow() {
        when(tokens.findAgentByToken(Sha256.hex("svla_live"), NOW)).thenReturn(Optional.of(agent));

        assertThat(service.verify("svla_live")).contains(agent);
        assertThat(service.verify("svla_unknown")).isEmpty();
    }
}
