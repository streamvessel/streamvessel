package com.streamvessel.be.security.otp;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import com.streamvessel.be.repository.LoginChallengeRepository;
import com.streamvessel.be.repository.entity.LoginChallengeEntity;
import com.streamvessel.be.util.Sha256;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;

class LoginChallengeServiceVerifyTest {

    private static final Instant NOW = Instant.parse("2026-08-11T10:00:00Z");
    private static final String CODE = "123456";
    private static final String LINK_TOKEN = "link-token-value";
    private static final String IP = "203.0.113.5";

    private LoginChallengeRepository repository;
    private PasswordEncoder encoder;
    private LoginChallengeService service;
    private LoginChallengeEntity challenge;

    @BeforeEach
    void setUp() {
        repository = mock(LoginChallengeRepository.class);
        // 1 row updated = the atomic guard was won; the lost-guard cases (0) are stubbed per-test.
        when(repository.spendAttempt(anyLong(), anyShort())).thenReturn(1);
        when(repository.burn(anyLong(), any())).thenReturn(1);
        encoder = spy(new BCryptPasswordEncoder(4)); // fast in tests
        service = new LoginChallengeService(
                repository,
                encoder,
                mock(LoginCodeMailer.class),
                new OtpProperties(600, (short) 5, 5, 20, 10, 5),
                Clock.fixed(NOW, ZoneOffset.UTC));
        challenge = liveChallenge();
    }

    @Test
    void correctCodeVerifiesAndBurnsTheChallenge() {
        when(repository.findLive(eq("user@example.com"), any())).thenReturn(Optional.of(challenge));

        assertThat(service.verifyCode(" User@Example.com ", CODE, IP)).contains("user@example.com");

        verify(repository).spendAttempt(1L, (short) 5);
        verify(repository).burn(1L, NOW);
    }

    @Test
    void aSuccessfulLoginDoesNotCountTowardsTheDailyFailureCap() {
        // The attempt is spent before comparing (the atomic guard), so a correct code must hand
        // it back — otherwise ~10 normal logins a day would lock the address out.
        when(repository.findLive(eq("user@example.com"), any())).thenReturn(Optional.of(challenge));

        assertThat(service.verifyCode("user@example.com", CODE, IP)).isPresent();

        verify(repository).refundAttempt(1L);
    }

    @Test
    void wrongCodeIsRejectedAndKeepsTheSpentAttempt() {
        when(repository.findLive(eq("user@example.com"), any())).thenReturn(Optional.of(challenge));

        assertThat(service.verifyCode("user@example.com", "000000", IP)).isEmpty();

        verify(repository).spendAttempt(1L, (short) 5);
        verify(repository, never()).refundAttempt(anyLong());
        verify(repository, never()).burn(anyLong(), any());
    }

    @Test
    void exhaustedAttemptsRejectWithoutComparing() {
        when(repository.findLive(eq("user@example.com"), any())).thenReturn(Optional.of(challenge));
        when(repository.spendAttempt(1L, (short) 5)).thenReturn(0); // atomic guard already lost

        assertThat(service.verifyCode("user@example.com", CODE, IP)).isEmpty();

        verify(encoder, never()).matches(any(), anyString());
        verify(repository, never()).burn(anyLong(), any());
    }

    @Test
    void expiredChallengeIsRejected() {
        // findLive filters on expiry in SQL, so an expired challenge is simply not found.
        when(repository.findLive(eq("user@example.com"), any())).thenReturn(Optional.empty());

        assertThat(service.verifyCode("user@example.com", CODE, IP)).isEmpty();

        verify(repository, never()).spendAttempt(anyLong(), anyShort());
    }

    @Test
    void dailyFailureCapRejectsBeforeSpendingAnAttempt() {
        // The challenge is live and the code is correct: only the cap may reject this.
        when(repository.findLive(eq("user@example.com"), any())).thenReturn(Optional.of(challenge));
        when(repository.countFailuresSince(eq("user@example.com"), any())).thenReturn(10L);

        assertThat(service.verifyCode("user@example.com", CODE, IP)).isEmpty();

        verify(repository, never()).spendAttempt(anyLong(), anyShort());
        verify(repository, never()).burn(anyLong(), any());
    }

    @Test
    void validLinkTokenVerifiesAndBurnsTheChallenge() {
        when(repository.findLiveByLinkTokenHash(eq(Sha256.hex(LINK_TOKEN)), any()))
                .thenReturn(Optional.of(challenge));

        assertThat(service.verifyLink(LINK_TOKEN, IP)).contains("user@example.com");

        verify(repository).burn(1L, NOW);
        // High-entropy token: no attempt budget is spent, so bad links cannot exhaust a user's code.
        verify(repository, never()).spendAttempt(anyLong(), anyShort());
    }

    @Test
    void replayedLinkTokenIsRejectedWhenAnotherRequestAlreadyBurnedIt() {
        when(repository.findLiveByLinkTokenHash(anyString(), any())).thenReturn(Optional.of(challenge));
        when(repository.burn(anyLong(), any())).thenReturn(0); // lost the race

        assertThat(service.verifyLink(LINK_TOKEN, IP)).isEmpty();
    }

    @Test
    void unknownLinkTokenIsRejected() {
        when(repository.findLiveByLinkTokenHash(anyString(), any())).thenReturn(Optional.empty());

        assertThat(service.verifyLink("nope", IP)).isEmpty();
    }

    private LoginChallengeEntity liveChallenge() {
        LoginChallengeEntity live = new LoginChallengeEntity();
        live.setId(1L);
        live.setEmail("user@example.com");
        live.setCodeHash(encoder.encode(CODE));
        live.setLinkTokenHash(Sha256.hex(LINK_TOKEN));
        live.setClientIp("203.0.113.5");
        live.setFailedAttempts((short) 0);
        live.setResendCount((short) 0);
        live.setCreatedAt(NOW.minusSeconds(60));
        live.setExpiresAt(NOW.plusSeconds(540));
        return live;
    }
}
