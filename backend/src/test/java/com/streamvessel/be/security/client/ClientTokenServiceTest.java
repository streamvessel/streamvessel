package com.streamvessel.be.security.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.*;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class ClientTokenServiceTest {

    private static final Instant NOW = Instant.parse("2026-08-30T12:00:00Z");

    private final ClientAccessTokenRepository repository = mock(ClientAccessTokenRepository.class);
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
    private final ClientTokenService service = new ClientTokenService(repository, clock);

    @Test
    void mintReturnsAPlaintextTokenThatIsNeverStored() {
        when(repository.save(any(ClientAccessToken.class))).thenAnswer(i -> i.getArgument(0));

        MintedClientToken minted = service.mint(7L);

        assertThat(minted.plaintext()).startsWith("svcs_");
        // Pins entropy, not just format: 32 random bytes base64url-encode (no padding) to exactly
        // 43 chars, so a weakened secret size changes this length and fails here.
        assertThat(minted.plaintext()).hasSize(48);
        assertThat(minted.token().getTokenHash()).isNotEqualTo(minted.plaintext());
        assertThat(minted.token().getTokenHash()).hasSize(64);
        assertThat(minted.token().getExpiresAt()).isEqualTo(NOW.plus(30, ChronoUnit.DAYS));
    }

    @Test
    void mintProducesADifferentTokenEveryTime() {
        when(repository.save(any(ClientAccessToken.class))).thenAnswer(i -> i.getArgument(0));

        assertThat(service.mint(7L).plaintext()).isNotEqualTo(service.mint(7L).plaintext());
    }

    @Test
    void mintPurgesExpiredRows() {
        when(repository.save(any(ClientAccessToken.class))).thenAnswer(i -> i.getArgument(0));

        service.mint(7L);

        verify(repository).deleteExpiredBefore(eq(NOW), anyInt());
    }

    @Test
    void verifyResolvesAMintedTokenByItsHash() {
        when(repository.save(any(ClientAccessToken.class))).thenAnswer(i -> i.getArgument(0));
        MintedClientToken minted = service.mint(7L);
        when(repository.findByTokenHash(minted.token().getTokenHash())).thenReturn(Optional.of(minted.token()));

        assertThat(service.verify(minted.plaintext())).containsSame(minted.token());
    }

    @Test
    void verifyRejectsAnExpiredToken() {
        when(repository.findByTokenHash(any())).thenReturn(Optional.of(storedToken(NOW.minusSeconds(1), null)));

        assertThat(service.verify("svcs_whatever")).isEmpty();
    }

    @Test
    void verifyRejectsARevokedToken() {
        when(repository.findByTokenHash(any()))
                .thenReturn(Optional.of(storedToken(NOW.plus(1, ChronoUnit.DAYS), NOW.minusSeconds(1))));

        assertThat(service.verify("svcs_whatever")).isEmpty();
    }

    @Test
    void verifyRejectsAnUnknownToken() {
        when(repository.findByTokenHash(any())).thenReturn(Optional.empty());

        assertThat(service.verify("svcs_whatever")).isEmpty();
    }

    @Test
    void revokeStampsTheRow() {
        UUID id = UUID.randomUUID();
        ClientAccessToken stored = storedToken(NOW.plus(1, ChronoUnit.DAYS), null);
        when(repository.findById(id)).thenReturn(Optional.of(stored));

        service.revoke(id);

        assertThat(stored.getRevokedAt()).isEqualTo(NOW);
        verify(repository).save(stored);
    }

    @Test
    void revokingAnUnknownTokenIsASilentNoOp() {
        UUID id = UUID.randomUUID();
        when(repository.findById(id)).thenReturn(Optional.empty());

        service.revoke(id);

        verify(repository, never()).save(any());
    }

    private ClientAccessToken storedToken(Instant expiresAt, Instant revokedAt) {
        ClientAccessToken token = new ClientAccessToken();
        token.setId(UUID.randomUUID());
        token.setUserId(7L);
        token.setTokenHash("h");
        token.setCreatedAt(NOW);
        token.setExpiresAt(expiresAt);
        token.setRevokedAt(revokedAt);
        return token;
    }
}
