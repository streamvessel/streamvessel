package com.streamvessel.be.mcp.token;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import com.streamvessel.be.repository.UserRepository;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class McpTokenServiceTest {

    private final McpAccessTokenRepository repository = mock(McpAccessTokenRepository.class);
    private final McpTokenScopeRepository scopeRepository = mock(McpTokenScopeRepository.class);
    private final UserRepository userRepository = mock(UserRepository.class);
    private final McpTokenUsageRecorder usageRecorder = mock(McpTokenUsageRecorder.class);
    /** Pinned to the real present, so the relative expiries below still mean what they say, and
     *  fixed, so the ceiling can be asserted at the boundary rather than within a tolerance. */
    private static final Instant NOW = Instant.now();

    private final McpTokenService service = new McpTokenService(
            repository,
            scopeRepository,
            userRepository,
            usageRecorder,
            Clock.fixed(NOW, ZoneOffset.UTC),
            Optional.empty(),
            List.of());

    @Test
    void mintReturnsAPlaintextTokenThatIsNeverStored() {
        when(repository.save(any(McpAccessToken.class))).thenAnswer(i -> i.getArgument(0));

        MintedToken minted = service.mint(7L, "Claude Desktop", McpScope.READ.filePermissions(), null);

        assertThat(minted.plaintext()).startsWith("svmcp_");
        // Pins entropy, not just format: 32 random bytes base64url-encode (no padding) to exactly
        // 43 chars, so a weakened secret size (e.g. 8 bytes) changes this length and fails here.
        assertThat(minted.plaintext()).hasSize(49);
        assertThat(minted.token().getTokenHash()).isNotEqualTo(minted.plaintext());
        assertThat(minted.token().getTokenHash()).hasSize(64);
        assertThat(minted.token().getTokenPrefix()).hasSize(14);
        assertThat(minted.plaintext()).startsWith(minted.token().getTokenPrefix());
    }

    @Test
    void mintProducesADifferentTokenEveryTime() {
        when(repository.save(any(McpAccessToken.class))).thenAnswer(i -> i.getArgument(0));

        assertThat(service.mint(7L, "a", McpScope.READ.filePermissions(), null).plaintext())
                .isNotEqualTo(service.mint(7L, "b", McpScope.READ.filePermissions(), null)
                        .plaintext());
    }

    /** A bearer credential pasted into a third-party client's config file: absent must not mean
     *  forever. */
    @Test
    void mintWithoutAnExpiryStillExpires() {
        when(repository.save(any(McpAccessToken.class))).thenAnswer(i -> i.getArgument(0));

        MintedToken minted = service.mint(7L, "Claude Desktop", McpScope.READ.filePermissions(), null);

        assertThat(minted.token().getExpiresAt()).isEqualTo(NOW.plus(90, ChronoUnit.DAYS));
    }

    @Test
    void mintKeepsAnExpiryAtTheCeiling() {
        when(repository.save(any(McpAccessToken.class))).thenAnswer(i -> i.getArgument(0));
        Instant asked = NOW.plus(365, ChronoUnit.DAYS);

        assertThat(service.mint(7L, "n", McpScope.READ.filePermissions(), asked)
                        .token()
                        .getExpiresAt())
                .isEqualTo(asked);
    }

    /**
     * The expiry is an absolute instant the caller worked out on its own clock. A UI offering "1
     * year" from a laptop a few seconds ahead of the server would otherwise be refused, and told
     * to ask for at most exactly what it asked for.
     */
    @Test
    void mintAcceptsAYearMeasuredOnAClockRunningAheadOfTheServer() {
        when(repository.save(any(McpAccessToken.class))).thenAnswer(i -> i.getArgument(0));
        Instant asked = NOW.plus(365, ChronoUnit.DAYS).plus(1, ChronoUnit.HOURS);

        assertThat(service.mint(7L, "n", McpScope.READ.filePermissions(), asked)
                        .token()
                        .getExpiresAt())
                .isEqualTo(asked);
    }

    /** Refused rather than shortened: a caller told it has a decade and given a year would only
     *  find out when the token stopped working. */
    @Test
    void mintRefusesAnExpiryPastTheCeilingAndItsSkewAllowance() {
        assertThatThrownBy(() -> service.mint(7L, "n", McpScope.FULL.filePermissions(), NOW.plus(367, ChronoUnit.DAYS)))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST));

        verify(repository, never()).save(any());
    }

    @Test
    void verifyResolvesAMintedTokenByItsHash() {
        when(repository.save(any(McpAccessToken.class))).thenAnswer(i -> i.getArgument(0));
        MintedToken minted = service.mint(7L, "n", McpScope.WRITE.filePermissions(), null);
        when(repository.findByTokenHash(minted.token().getTokenHash())).thenReturn(Optional.of(minted.token()));

        assertThat(service.verify(minted.plaintext())).containsSame(minted.token());
    }

    @Test
    void verifyRejectsAnUnknownToken() {
        when(repository.findByTokenHash(any())).thenReturn(Optional.empty());

        assertThat(service.verify("svmcp_nope")).isEmpty();
    }

    @Test
    void verifyRejectsARevokedToken() {
        McpAccessToken token = tokenWith(t -> t.setRevokedAt(Instant.now().minus(1, ChronoUnit.MINUTES)));
        when(repository.findByTokenHash(any())).thenReturn(Optional.of(token));

        assertThat(service.verify("svmcp_whatever")).isEmpty();
    }

    @Test
    void verifyRejectsAnExpiredToken() {
        McpAccessToken token = tokenWith(t -> t.setExpiresAt(Instant.now().minus(1, ChronoUnit.MINUTES)));
        when(repository.findByTokenHash(any())).thenReturn(Optional.of(token));

        assertThat(service.verify("svmcp_whatever")).isEmpty();
    }

    /** A null expiry is refused, not read as forever, and not dereferenced into a 500. */
    @Test
    void verifyRejectsATokenThatCarriesNoExpiry() {
        McpAccessToken token = tokenWith(t -> t.setExpiresAt(null));
        when(repository.findByTokenHash(any())).thenReturn(Optional.of(token));

        assertThat(service.verify("svmcp_whatever")).isEmpty();
    }

    @Test
    void verifyAcceptsATokenWhoseExpiryHasNotPassed() {
        McpAccessToken token = tokenWith(t -> t.setExpiresAt(Instant.now().plus(1, ChronoUnit.HOURS)));
        when(repository.findByTokenHash(any())).thenReturn(Optional.of(token));

        assertThat(service.verify("svmcp_whatever")).isPresent();
    }

    /** Throttling is the recorder's job (see McpTokenUsageRecorderTest); verify just delegates. */
    @Test
    void verifyRecordsUseThroughTheUsageRecorder() {
        McpAccessToken token = tokenWith(t -> t.setLastUsedAt(Instant.now().minus(2, ChronoUnit.HOURS)));
        when(repository.findByTokenHash(any())).thenReturn(Optional.of(token));

        service.verify("svmcp_whatever");

        verify(usageRecorder).recordUse(token);
    }

    @Test
    void verifyDoesNotRecordUseForARejectedToken() {
        McpAccessToken token = tokenWith(t -> t.setRevokedAt(Instant.now().minus(1, ChronoUnit.MINUTES)));
        when(repository.findByTokenHash(any())).thenReturn(Optional.of(token));

        service.verify("svmcp_whatever");

        verifyNoInteractions(usageRecorder);
    }

    @Test
    void revokeStampsTheTokenAndReportsSuccess() {
        UUID id = UUID.randomUUID();
        McpAccessToken token = tokenWith(t -> {});
        when(repository.findByIdAndUserId(id, 7L)).thenReturn(Optional.of(token));

        assertThat(service.revoke(7L, id)).isTrue();
        assertThat(token.getRevokedAt()).isNotNull();
        verify(repository).save(token);
    }

    /** Another user's token is indistinguishable from a missing one — the caller 404s either way. */
    @Test
    void revokeReportsFailureWhenTheTokenIsNotTheUsers() {
        UUID id = UUID.randomUUID();
        when(repository.findByIdAndUserId(id, 7L)).thenReturn(Optional.empty());

        assertThat(service.revoke(7L, id)).isFalse();
        verify(repository, never()).save(any());
    }

    @Test
    void listReturnsTheUsersTokensNewestFirst() {
        McpAccessToken token = tokenWith(t -> {});
        when(repository.findAllByUserIdOrderByCreatedAtDesc(7L)).thenReturn(List.of(token));

        assertThat(service.list(7L)).containsExactly(token);
    }

    private McpAccessToken tokenWith(java.util.function.Consumer<McpAccessToken> customizer) {
        McpAccessToken token = new McpAccessToken();
        token.setUserId(7L);
        token.setFilePermissions(McpScope.READ.filePermissions());
        token.setCreatedAt(Instant.now());
        token.setExpiresAt(Instant.now().plus(30, ChronoUnit.DAYS));
        customizer.accept(token);
        return token;
    }
}
