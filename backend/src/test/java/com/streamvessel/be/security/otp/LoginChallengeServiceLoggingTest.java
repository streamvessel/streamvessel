package com.streamvessel.be.security.otp;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.streamvessel.be.email.EmailDeliveryException;
import com.streamvessel.be.repository.LoginChallengeRepository;
import com.streamvessel.be.repository.entity.LoginChallengeEntity;
import com.streamvessel.be.util.Sha256;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.slf4j.LoggerFactory;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * An attack on these public endpoints has to be visible to an operator, so each rejection is
 * pinned as recorded at all, at a level separating attack-shaped events from typo-shaped ones, and
 * carrying email and client IP — never the wording, which is not a contract.
 */
class LoginChallengeServiceLoggingTest {

    private static final Instant NOW = Instant.parse("2026-08-11T10:00:00Z");
    private static final String EMAIL = "user@example.com";
    private static final String IP = "203.0.113.5";
    private static final String CODE = "123456";
    private static final String LINK_TOKEN = "link-token-value";

    private LoginChallengeRepository repository;
    private LoginCodeMailer mailer;
    private PasswordEncoder encoder;
    private LoginChallengeService service;
    private Logger logger;
    private Level originalLevel;
    private ListAppender<ILoggingEvent> events;

    @BeforeEach
    void setUp() {
        repository = mock(LoginChallengeRepository.class);
        mailer = mock(LoginCodeMailer.class);
        encoder = new BCryptPasswordEncoder(4);
        when(repository.reissue(anyLong(), anyString(), anyString(), any(), anyInt()))
                .thenReturn(1);
        when(repository.spendAttempt(anyLong(), anyShort())).thenReturn(1);
        when(repository.burn(anyLong(), any())).thenReturn(1);
        service = new LoginChallengeService(
                repository,
                encoder,
                mailer,
                new OtpProperties(600, (short) 5, 5, 20, 10, 3),
                Clock.fixed(NOW, ZoneOffset.UTC));

        events = new ListAppender<>();
        events.start();
        logger = (Logger) LoggerFactory.getLogger(LoginChallengeService.class);
        originalLevel = logger.getLevel();
        logger.setLevel(Level.INFO);
        logger.addAppender(events);
    }

    @AfterEach
    void detach() {
        logger.detachAppender(events);
        // setLevel is JVM-wide logger state, not scoped to this test instance — leaving it at
        // INFO would silently change what any later test in the same JVM captures.
        logger.setLevel(originalLevel);
    }

    @Test
    void perEmailRateLimitSuppressionIsRecordedAtInfoWithEmailAndIp() {
        when(repository.countByEmailAndCreatedAtAfter(eq(EMAIL), any())).thenReturn(5L);

        service.request(EMAIL, IP);

        assertThat(eventsAt(Level.INFO)).anySatisfy(e -> assertThat(e).contains(EMAIL, IP));
        assertThat(eventsAt(Level.WARN)).isEmpty();
    }

    /** One source across many addresses is mail-bombing shaped — the alertable one of the two. */
    @Test
    void perIpRateLimitSuppressionIsRecordedAtWarnWithEmailAndIp() {
        when(repository.countByClientIpAndCreatedAtAfter(eq(IP), any())).thenReturn(20L);

        service.request(EMAIL, IP);

        assertThat(eventsAt(Level.WARN)).anySatisfy(e -> assertThat(e).contains(EMAIL, IP));
    }

    @Test
    void theResendCapRejectionIsRecordedWithEmailAndIp() {
        when(repository.findLive(eq(EMAIL), any())).thenReturn(Optional.of(liveChallenge()));
        when(repository.reissue(anyLong(), anyString(), anyString(), any(), anyInt()))
                .thenReturn(0);

        service.request(EMAIL, IP);

        assertThat(allEvents()).anySatisfy(e -> assertThat(e).contains(EMAIL, IP));
    }

    @Test
    void anExhaustedAttemptBudgetIsRecordedAtWarnWithEmailAndIp() {
        when(repository.findLive(eq(EMAIL), any())).thenReturn(Optional.of(liveChallenge()));
        when(repository.spendAttempt(anyLong(), anyShort())).thenReturn(0);

        service.verifyCode(EMAIL, CODE, IP);

        assertThat(eventsAt(Level.WARN)).anySatisfy(e -> assertThat(e).contains(EMAIL, IP));
    }

    @Test
    void theDailyFailureCapRejectionIsRecordedAtWarnWithEmailAndIp() {
        when(repository.countFailuresSince(eq(EMAIL), any())).thenReturn(10L);

        service.verifyCode(EMAIL, CODE, IP);

        assertThat(eventsAt(Level.WARN)).anySatisfy(e -> assertThat(e).contains(EMAIL, IP));
    }

    @Test
    void aLostBurnRaceIsRecordedWithEmailAndIp() {
        when(repository.findLiveByLinkTokenHash(anyString(), any())).thenReturn(Optional.of(liveChallenge()));
        when(repository.burn(anyLong(), any())).thenReturn(0);

        service.verifyLink(LINK_TOKEN, IP);

        assertThat(allEvents()).anySatisfy(e -> assertThat(e).contains(EMAIL, IP));
    }

    /**
     * Logs are read, shipped and retained far more widely than the database, so no credential —
     * code, raw link token, or either stored hash — may ever reach them.
     *
     * <p>The stubbing walks every {@code log.*} call site in {@link LoginChallengeService}, so the
     * count below is what keeps a newly added one from escaping the check. In particular the
     * wrong-code compare, the branch most tempting to instrument with the submitted value.
     */
    @Test
    void noLogLineCarriesACredentialOrItsHash() {
        LoginChallengeEntity live = liveChallenge();
        String wrongCode = "000000";

        // request(): a fresh issue succeeds silently, and is what captures the real generated
        // credentials the assertion below looks for.
        when(repository.countByEmailAndCreatedAtAfter(eq(EMAIL), any())).thenReturn(0L);
        when(repository.countByClientIpAndCreatedAtAfter(eq(IP), any())).thenReturn(0L);
        when(repository.findLive(eq(EMAIL), any())).thenReturn(Optional.empty());
        service.request(EMAIL, IP);

        // request(): purge fails but must not block the login it was housekeeping for.
        doThrow(new CannotAcquireLockException("purge lock timeout"))
                .when(repository)
                .deleteOlderThan(any(), anyInt());
        service.request(EMAIL, IP);
        // doReturn, not when(...): the method is still stubbed to throw, and when(...) would have
        // to invoke it to register the next stub.
        doReturn(0).when(repository).deleteOlderThan(any(), anyInt());

        // request(): per-email rate limit.
        when(repository.countByEmailAndCreatedAtAfter(eq(EMAIL), any())).thenReturn(5L);
        service.request(EMAIL, IP);
        when(repository.countByEmailAndCreatedAtAfter(eq(EMAIL), any())).thenReturn(0L);

        // request(): per-IP rate limit.
        when(repository.countByClientIpAndCreatedAtAfter(eq(IP), any())).thenReturn(20L);
        service.request(EMAIL, IP);
        when(repository.countByClientIpAndCreatedAtAfter(eq(IP), any())).thenReturn(0L);

        // request(): lost the unique-index race on insert.
        when(repository.saveAndFlush(any()))
                .thenThrow(new DataIntegrityViolationException("uq_login_challenges_live_email"));
        service.request(EMAIL, IP);

        // request(): resend cap reached against an existing live challenge.
        when(repository.findLive(eq(EMAIL), any())).thenReturn(Optional.of(live));
        when(repository.reissue(anyLong(), anyString(), anyString(), any(), anyInt()))
                .thenReturn(0);
        service.request(EMAIL, IP);

        // request(): mail provider rejects the send after the row is committed. doAnswer for the
        // same reason as the doReturn above.
        when(repository.findLive(eq(EMAIL), any())).thenReturn(Optional.empty());
        doAnswer(invocation -> invocation.getArgument(0)).when(repository).saveAndFlush(any());
        doThrow(new EmailDeliveryException("send failed", new RuntimeException("smtp down")))
                .when(mailer)
                .send(eq(EMAIL), anyString(), anyString());
        service.request(EMAIL, IP);

        // verifyCode(): daily failure cap, checked ahead of any live-challenge lookup.
        when(repository.countFailuresSince(eq(EMAIL), any())).thenReturn(10L);
        service.verifyCode(EMAIL, wrongCode, IP);
        when(repository.countFailuresSince(eq(EMAIL), any())).thenReturn(0L);

        // verifyCode(): no live challenge for the address.
        service.verifyCode(EMAIL, wrongCode, IP);

        // verifyCode(): attempt budget exhausted before the compare runs.
        when(repository.findLive(eq(EMAIL), any())).thenReturn(Optional.of(live));
        when(repository.spendAttempt(anyLong(), anyShort())).thenReturn(0);
        service.verifyCode(EMAIL, wrongCode, IP);

        // verifyCode(): budget available, compare fails.
        when(repository.spendAttempt(anyLong(), anyShort())).thenReturn(1);
        service.verifyCode(EMAIL, wrongCode, IP);

        // verifyLink(): no live challenge for the token.
        when(repository.findLiveByLinkTokenHash(anyString(), any())).thenReturn(Optional.empty());
        service.verifyLink(LINK_TOKEN, IP);

        // verifyLink(): lost the burn race — the same helper backs verifyCode's success path.
        when(repository.findLiveByLinkTokenHash(anyString(), any())).thenReturn(Optional.of(live));
        when(repository.burn(anyLong(), any())).thenReturn(0);
        service.verifyLink(LINK_TOKEN, IP);

        ArgumentCaptor<String> code = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<String> token = ArgumentCaptor.forClass(String.class);
        verify(mailer, times(3)).send(eq(EMAIL), code.capture(), token.capture());

        assertThat(allEvents()).hasSize(12).allSatisfy(e -> {
            var s = assertThat(e)
                    .doesNotContain(wrongCode)
                    .doesNotContain(LINK_TOKEN)
                    .doesNotContain(live.getCodeHash())
                    .doesNotContain(live.getLinkTokenHash());
            code.getAllValues().forEach(s::doesNotContain);
            token.getAllValues().forEach(s::doesNotContain);
        });
    }

    private List<String> eventsAt(Level level) {
        return events.list.stream()
                .filter(event -> event.getLevel() == level)
                .map(ILoggingEvent::getFormattedMessage)
                .toList();
    }

    private List<String> allEvents() {
        return events.list.stream().map(ILoggingEvent::getFormattedMessage).toList();
    }

    private LoginChallengeEntity liveChallenge() {
        LoginChallengeEntity live = new LoginChallengeEntity();
        live.setId(1L);
        live.setEmail(EMAIL);
        live.setCodeHash(encoder.encode(CODE));
        live.setLinkTokenHash(Sha256.hex(LINK_TOKEN));
        live.setClientIp(IP);
        live.setFailedAttempts((short) 0);
        live.setResendCount((short) 0);
        live.setCreatedAt(NOW.minusSeconds(60));
        live.setExpiresAt(NOW.plusSeconds(540));
        return live;
    }
}
