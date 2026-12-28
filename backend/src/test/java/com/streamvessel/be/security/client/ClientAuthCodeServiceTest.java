package com.streamvessel.be.security.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.*;

import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.Sha256;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;

class ClientAuthCodeServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-02T12:00:00Z");
    private static final String VERIFIER = "a-code-verifier-of-a-perfectly-reasonable-length";

    private final ClientAuthCodeRepository repository = mock(ClientAuthCodeRepository.class);
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
    private final ClientAuthCodeService service = new ClientAuthCodeService(repository, clock);

    private static String challengeFor(String verifier) {
        return Base64Url.encode(Sha256.bytes(verifier));
    }

    /** Arranges the repository so {@code code} is live and bound to {@code challenge}. */
    private String givenStoredCode(String challenge) {
        when(repository.save(any(ClientAuthCode.class))).thenAnswer(i -> i.getArgument(0));
        String plaintext = service.mint(7L, challenge);

        ClientAuthCode stored = captureSaved();
        when(repository.claim(stored.getCodeHash(), NOW)).thenReturn(1);
        when(repository.findByCodeHash(stored.getCodeHash())).thenReturn(Optional.of(stored));
        return plaintext;
    }

    private ClientAuthCode captureSaved() {
        var captor = org.mockito.ArgumentCaptor.forClass(ClientAuthCode.class);
        verify(repository, atLeastOnce()).save(captor.capture());
        return captor.getValue();
    }

    @Test
    void mintReturnsAPlaintextCodeThatIsNeverStored() {
        when(repository.save(any(ClientAuthCode.class))).thenAnswer(i -> i.getArgument(0));

        String plaintext = service.mint(7L, "challenge");

        ClientAuthCode saved = captureSaved();
        // 32 random bytes base64url-encode (no padding) to exactly 43 chars, so a weakened secret
        // size changes this length and fails here.
        assertThat(plaintext).hasSize(43);
        assertThat(saved.getCodeHash()).isNotEqualTo(plaintext).hasSize(64);
        assertThat(saved.getUserId()).isEqualTo(7L);
        assertThat(saved.getCodeChallenge()).isEqualTo("challenge");
        assertThat(saved.getExpiresAt()).isEqualTo(NOW.plusSeconds(60));
    }

    @Test
    void mintProducesADifferentCodeEveryTime() {
        when(repository.save(any(ClientAuthCode.class))).thenAnswer(i -> i.getArgument(0));

        assertThat(service.mint(7L, "c")).isNotEqualTo(service.mint(7L, "c"));
    }

    @Test
    void mintPurgesExpiredRows() {
        when(repository.save(any(ClientAuthCode.class))).thenAnswer(i -> i.getArgument(0));

        service.mint(7L, "challenge");

        verify(repository).deleteExpiredBefore(eq(NOW), anyInt());
    }

    @Test
    void aFailedPurgeDoesNotCostTheUserTheirCompletedLogin() {
        when(repository.save(any(ClientAuthCode.class))).thenAnswer(i -> i.getArgument(0));
        when(repository.deleteExpiredBefore(any(), anyInt()))
                .thenThrow(new DataAccessResourceFailureException("db down"));

        assertThat(service.mint(7L, "challenge")).isNotBlank();
    }

    @Test
    void redeemAnswersTheUserIdWhenTheVerifierMatches() {
        String code = givenStoredCode(challengeFor(VERIFIER));

        assertThat(service.redeem(code, VERIFIER)).contains(7L);
    }

    @Test
    void redeemRefusesAMismatchedVerifier() {
        String code = givenStoredCode(challengeFor(VERIFIER));

        assertThat(service.redeem(code, "some-other-verifier")).isEmpty();
    }

    /**
     * The claim runs before the compare, so a wrong verifier still spends the code — OAuth 2.1's
     * revoke-on-failed-exchange. Without it a leaked code could be brute-forced against.
     */
    @Test
    void aMismatchedVerifierStillSpendsTheCode() {
        String code = givenStoredCode(challengeFor(VERIFIER));

        service.redeem(code, "some-other-verifier");

        verify(repository).claim(anyString(), eq(NOW));
    }

    @Test
    void redeemAnswersEmptyWhenTheCodeCannotBeClaimed() {
        when(repository.claim(anyString(), any())).thenReturn(0);

        assertThat(service.redeem("unknown-code", VERIFIER)).isEmpty();
        // Nothing is read once the claim comes back empty — unknown, expired and already-redeemed
        // are one outcome on purpose.
        verify(repository, never()).findByCodeHash(anyString());
    }

    @Test
    void redeemAnswersEmptyForNullInput() {
        assertThat(service.redeem(null, VERIFIER)).isEmpty();
        assertThat(service.redeem("code", null)).isEmpty();
        verifyNoInteractions(repository);
    }
}
