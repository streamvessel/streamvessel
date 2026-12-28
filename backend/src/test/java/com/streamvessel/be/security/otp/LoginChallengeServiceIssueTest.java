package com.streamvessel.be.security.otp;

import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import com.streamvessel.be.email.EmailSender;
import com.streamvessel.be.email.EmailShell;
import com.streamvessel.be.repository.LoginChallengeRepository;
import com.streamvessel.be.repository.entity.LoginChallengeEntity;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;

class LoginChallengeServiceIssueTest {

    private static final Instant NOW = Instant.parse("2026-08-11T10:00:00Z");
    // Prod's own caps, distinct from each other where they can be, so a swapped argument fails.
    private static final OtpProperties PROPERTIES = new OtpProperties(600, (short) 5, 5, 20, 10, 3);

    private LoginChallengeRepository repository;
    private EmailSender emailSender;
    private LoginChallengeService service;

    @BeforeEach
    void setUp() {
        repository = mock(LoginChallengeRepository.class);
        emailSender = mock(EmailSender.class);
        // 1 row updated = the reissue landed; the cap-spent case (0) is stubbed per-test.
        when(repository.reissue(anyLong(), anyString(), anyString(), any(), anyInt()))
                .thenReturn(1);
        PasswordEncoder encoder = new BCryptPasswordEncoder(4); // fast in tests
        // A real mailer over a mocked sender, so assertions can read the rendered body.
        LoginCodeMailer mailer = new LoginCodeMailer(
                emailSender,
                new MagicLinkBuilder(HTTPS_APP_STREAMVESSEL_TEST),
                PROPERTIES,
                new EmailShell(HTTPS_APP_STREAMVESSEL_TEST, "", ""));
        service = new LoginChallengeService(repository, encoder, mailer, PROPERTIES, Clock.fixed(NOW, ZoneOffset.UTC));
    }

    @Test
    void issuesChallengeWithHashedCredentialsAndSendsOneEmail() {
        when(repository.findLive(eq("user@example.com"), any())).thenReturn(Optional.empty());

        service.request("  User@Example.COM ", "203.0.113.5");

        ArgumentCaptor<LoginChallengeEntity> saved = ArgumentCaptor.forClass(LoginChallengeEntity.class);
        verify(repository).saveAndFlush(saved.capture());
        LoginChallengeEntity challenge = saved.getValue();

        assertThat(challenge.getEmail()).isEqualTo("user@example.com"); // trimmed + lowercased
        assertThat(challenge.getCodeHash()).startsWith("$2"); // BCrypt, not plaintext
        assertThat(challenge.getLinkTokenHash()).hasSize(64); // SHA-256 hex
        assertThat(challenge.getFailedAttempts()).isEqualTo((short) 0);
        assertThat(challenge.getResendCount()).isEqualTo((short) 0);
        assertThat(challenge.getExpiresAt()).isEqualTo(NOW.plusSeconds(600));
        assertThat(challenge.getClientIp()).isEqualTo("203.0.113.5");

        verify(emailSender).send(eq("user@example.com"), anyString(), anyString());
    }

    @Test
    void emailCarriesBothASixDigitCodeAndTheMagicLink() {
        when(repository.findLive(anyString(), any())).thenReturn(Optional.empty());

        service.request("user@example.com", "203.0.113.5");

        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        verify(emailSender).send(anyString(), anyString(), body.capture());

        assertThat(body.getValue()).containsPattern("\\b\\d{6}\\b");
        assertThat(body.getValue()).contains(HTTPS_APP_STREAMVESSEL_TEST + "/login/verify#token=");
    }

    @Test
    void reRequestReusesTheLiveRowWithFreshCredentials() {
        LoginChallengeEntity live = existingChallenge((short) 4, (short) 0);
        when(repository.findLive(eq("user@example.com"), any())).thenReturn(Optional.of(live));

        service.request("user@example.com", "203.0.113.9");

        // Fresh credentials and a fresh expiry into the same row — no insert. That the statement
        // leaves failedAttempts alone takes a real database (LoginChallengeIssueIT): a mock cannot
        // show what SQL does not touch.
        verify(repository)
                .reissue(eq(1L), startsWith("$2"), argThat(h -> h.length() == 64), eq(NOW.plusSeconds(600)), eq(3));
        verify(repository, never()).saveAndFlush(any());
        verify(emailSender).send(eq("user@example.com"), anyString(), anyString());
    }

    @Test
    void resendCapStopsUnboundedMailFromOneReusedRow() {
        // Reissues reuse the row, so the per-hour row count stays at 1 forever; without this cap
        // `request` is an unbounded mail-sending primitive aimed at any address.
        LoginChallengeEntity live = existingChallenge((short) 0, (short) 5);
        when(repository.findLive(eq("user@example.com"), any())).thenReturn(Optional.of(live));
        when(repository.reissue(anyLong(), anyString(), anyString(), any(), anyInt()))
                .thenReturn(0);

        service.request("user@example.com", "203.0.113.9");

        verifyNoInteractions(emailSender);
    }

    @Test
    void retiresAnExpiredRowBeforeLookingForALiveOne() {
        // Ordering matters: an expired row left unretired locks the address out of the single live
        // slot until retention purges it.
        when(repository.findLive(anyString(), any())).thenReturn(Optional.empty());

        service.request("user@example.com", "203.0.113.5");

        var order = inOrder(repository);
        order.verify(repository).retireStale("user@example.com", NOW, (short) 5);
        order.verify(repository).findLive("user@example.com", NOW);
    }

    @Test
    void concurrentFirstRequestLosingTheUniqueIndexRaceStaysSilent() {
        when(repository.findLive(anyString(), any())).thenReturn(Optional.empty());
        doThrow(new DataIntegrityViolationException("uq_login_challenges_live_email"))
                .when(repository)
                .saveAndFlush(any());

        // Must not surface as a 500 — that would also reveal that a challenge already exists.
        service.request("user@example.com", "203.0.113.5");

        verifyNoInteractions(emailSender);
    }

    @Test
    void perEmailRateLimitSuppressesSendWithoutRevealingAnything() {
        when(repository.countByEmailAndCreatedAtAfter(eq("user@example.com"), any()))
                .thenReturn(5L);

        service.request("user@example.com", "203.0.113.5");

        verifyNoInteractions(emailSender);
        verify(repository, never()).saveAndFlush(any());
    }

    @Test
    void aRateLimitedRequestDoesNoWriteWork() {
        // Throttled traffic is the traffic an attacker controls: it must buy no write transactions.
        when(repository.countByEmailAndCreatedAtAfter(eq("user@example.com"), any()))
                .thenReturn(5L);

        service.request("user@example.com", "203.0.113.5");

        verify(repository, never()).deleteOlderThan(any(), anyInt());
        verify(repository, never()).retireStale(anyString(), any(), anyShort());
        verify(repository, never()).saveAndFlush(any());
        verify(repository, never()).reissue(anyLong(), anyString(), anyString(), any(), anyInt());
    }

    @Test
    void perIpRateLimitSuppressesSend() {
        when(repository.countByClientIpAndCreatedAtAfter(eq("203.0.113.5"), any()))
                .thenReturn(20L);

        service.request("user@example.com", "203.0.113.5");

        verifyNoInteractions(emailSender);
    }

    @Test
    void purgesExpiredRowsOnRequest() {
        when(repository.findLive(anyString(), any())).thenReturn(Optional.empty());

        service.request("user@example.com", "203.0.113.5");

        verify(repository).deleteOlderThan(eq(NOW.minusSeconds(172800)), anyInt());
    }

    @Test
    void purgeFailureDoesNotBlockTheLoginItWasHousekeepingFor() {
        when(repository.findLive(anyString(), any())).thenReturn(Optional.empty());
        doThrow(new CannotAcquireLockException("purge lock timeout"))
                .when(repository)
                .deleteOlderThan(any(), anyInt());

        service.request("user@example.com", "203.0.113.5");

        verify(emailSender).send(eq("user@example.com"), anyString(), anyString());
    }

    private LoginChallengeEntity existingChallenge(short failedAttempts, short resendCount) {
        LoginChallengeEntity challenge = new LoginChallengeEntity();
        challenge.setId(1L);
        challenge.setEmail("user@example.com");
        challenge.setCodeHash("old-hash");
        challenge.setLinkTokenHash("old-token-hash");
        challenge.setClientIp("203.0.113.5");
        challenge.setFailedAttempts(failedAttempts);
        challenge.setResendCount(resendCount);
        challenge.setCreatedAt(NOW.minusSeconds(540));
        challenge.setExpiresAt(NOW.plusSeconds(60));
        return challenge;
    }
}
