package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.*;

import com.streamvessel.be.email.EmailDeliveryException;
import com.streamvessel.be.repository.ConnectionReportRepository;
import com.streamvessel.be.repository.entity.ConnectionReportEntity;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.dao.DataIntegrityViolationException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

class ConnectionReportServiceTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Instant NOW = Instant.parse("2026-08-19T10:00:00Z");
    private static final String ID = "3f1a5c88-3e5a-4c6e-9a1b-2d7e4f8a0b13";
    private static final String IP = "203.0.113.5";
    // Distinct values so a swapped argument fails the test.
    private static final ConnectionReportProperties PROPERTIES = new ConnectionReportProperties(
            "support@streamvessel.test", new ConnectionReportProperties.Report(262144, 16, 5, 200, 20, true));

    private ConnectionReportRepository repository;
    private ConnectionReportMailer mailer;
    private ConnectionReportService service;

    @BeforeEach
    void setUp() {
        repository = mock(ConnectionReportRepository.class);
        mailer = mock(ConnectionReportMailer.class);
        when(repository.existsByReportId(any())).thenReturn(false);
        when(repository.countByClientIpAndCreatedAtAfter(anyString(), any())).thenReturn(0L);
        when(repository.countByCreatedAtAfter(any())).thenReturn(0L);
        service = new ConnectionReportService(
                repository, new ConnectionReportValidator(), mailer, PROPERTIES, Clock.fixed(NOW, ZoneOffset.UTC));
    }

    private String body() {
        return """
                {"reportId":"%s","schemaVersion":1,"contact":{"email":"user@example.com"},
                 "attempts":[{"error":{"name":"NoSuchBucket"}}]}""".formatted(ID);
    }

    private String submit(String json) throws Exception {
        return submit(json, IP);
    }

    private String submit(String json, String clientIp) throws Exception {
        JsonNode root = MAPPER.readTree(json);
        return service.submit(root, json, json.getBytes(StandardCharsets.UTF_8), clientIp);
    }

    @Test
    void storesTheReportAndNotifiesSupport() throws Exception {
        String echoed = submit(body());

        assertThat(echoed).isEqualTo(ID);
        ArgumentCaptor<ConnectionReportEntity> saved = ArgumentCaptor.captor();
        verify(repository).saveAndFlush(saved.capture());
        ConnectionReportEntity entity = saved.getValue();
        assertThat(entity.getReportId()).isEqualTo(UUID.fromString(ID));
        assertThat(entity.getSchemaVersion()).isEqualTo(1);
        assertThat(entity.getContactEmail()).isEqualTo("user@example.com");
        assertThat(entity.getClientIp()).isEqualTo(IP);
        assertThat(entity.getCreatedAt()).isEqualTo(NOW); // server time, not the client's clock
        assertThat(entity.getPayload()).contains("NoSuchBucket");
        verify(mailer).send(any(), any(), any());
    }

    @Test
    void storesButDoesNotMailWhenNoInboxIsConfigured() throws Exception {
        ConnectionReportService noInbox = new ConnectionReportService(
                repository,
                new ConnectionReportValidator(),
                mailer,
                new ConnectionReportProperties("", PROPERTIES.report()),
                Clock.fixed(NOW, ZoneOffset.UTC));

        noInbox.submit(MAPPER.readTree(body()), body(), body().getBytes(StandardCharsets.UTF_8), IP);

        verify(repository).saveAndFlush(any());
        verify(mailer, never()).send(any(), any(), any());
    }

    @Test
    void rejectsAnInvalidEnvelopeWithoutWritingOrMailing() throws Exception {
        // getStatus() == 400, not just the exception type: 429 is the same type and must not pass.
        var thrown = catchThrowableOfType(ReportRejectedException.class, () -> submit("{\"reportId\":\"nope\"}"));

        assertThat(thrown.getStatus()).isEqualTo(400);
        verify(repository, never()).saveAndFlush(any());
        verify(mailer, never()).send(any(), any(), any());
    }

    @Test
    void aKnownReportIdIsAcceptedButStoredAndMailedOnlyOnce() throws Exception {
        when(repository.existsByReportId(UUID.fromString(ID))).thenReturn(true);

        assertThat(submit(body())).isEqualTo(ID);

        verify(repository, never()).saveAndFlush(any());
        verify(mailer, never()).send(any(), any(), any());
    }

    @Test
    void aDuplicateDoesNotConsumeRateLimitBudget() throws Exception {
        when(repository.existsByReportId(UUID.fromString(ID))).thenReturn(true);

        submit(body());

        // The dedupe check runs first precisely so a retry over a response WE lost cannot 429.
        verify(repository, never()).countByClientIpAndCreatedAtAfter(anyString(), any());
    }

    @Test
    void aConcurrentDuplicateInsertIsAlsoAccepted() throws Exception {
        // false past the dedupe gate, then true on store()'s re-check — the shape of a genuine
        // race: another request's insert committed in between.
        when(repository.existsByReportId(UUID.fromString(ID))).thenReturn(false, true);
        when(repository.saveAndFlush(any())).thenThrow(new DataIntegrityViolationException("uq"));

        assertThat(submit(body())).isEqualTo(ID);

        verify(mailer, never()).send(any(), any(), any());
    }

    @Test
    void aNonDuplicateSaveFailurePropagatesRatherThanBeingReportedAsSuccess() throws Exception {
        // existsByReportId is still stubbed false (setUp()): this is not a lost duplicate race —
        // e.g. a column-width violation — so the catch must not report it as a 202.
        when(repository.saveAndFlush(any()))
                .thenThrow(new DataIntegrityViolationException("value too long for column"));

        var thrown = catchThrowableOfType(DataIntegrityViolationException.class, () -> submit(body()));

        assertThat(thrown).isNotNull();
        verify(mailer, never()).send(any(), any(), any());
    }

    @Test
    void refusesTheSixthReportFromOneAddress() throws Exception {
        when(repository.countByClientIpAndCreatedAtAfter(eq(IP), any())).thenReturn(4L);
        assertThat(submit(body())).isEqualTo(ID); // the 5th

        when(repository.countByClientIpAndCreatedAtAfter(eq(IP), any())).thenReturn(5L);
        var thrown = catchThrowableOfType(ReportRejectedException.class, () -> submit(body()));

        assertThat(thrown.getStatus()).isEqualTo(429);
        assertThat(thrown.getCode()).isEqualTo("rate_limited");
        verify(repository, times(1)).saveAndFlush(any()); // only the 5th was stored
    }

    @Test
    void theRateLimitQueryAndTheStoredRowUseTheSameClampedClientIp() throws Exception {
        // Over 45 chars — the class of forwarded-for value the clamp exists for. Clamping in two
        // places (or one place too late) let the count query and the stored row use different
        // keys, so an over-length caller's own prior rows never matched and never tripped the
        // per-IP ceiling.
        String overLongIp = "1".repeat(60);
        String clampedIp = overLongIp.substring(0, 45);

        assertThat(submit(body(), overLongIp)).isEqualTo(ID);

        verify(repository).countByClientIpAndCreatedAtAfter(eq(clampedIp), any());
        verify(repository, never()).countByClientIpAndCreatedAtAfter(eq(overLongIp), any());
        ArgumentCaptor<ConnectionReportEntity> saved = ArgumentCaptor.captor();
        verify(repository).saveAndFlush(saved.capture());
        assertThat(saved.getValue().getClientIp()).isEqualTo(clampedIp);
    }

    @Test
    void refusesAboveTheGlobalStorageCeiling() throws Exception {
        // Per-IP bounds one reporter; this bounds the table against an attacker who rotates.
        when(repository.countByCreatedAtAfter(any())).thenReturn(200L);

        var thrown = catchThrowableOfType(ReportRejectedException.class, () -> submit(body()));

        assertThat(thrown.getStatus()).isEqualTo(429);
        verify(repository, never()).saveAndFlush(any());
    }

    @Test
    void mailsTheTwentiethReportAndSuppressesTheTwentyFirst() throws Exception {
        // The count is read before the insert, so report N sees N-1.
        when(repository.countByCreatedAtAfter(any())).thenReturn(19L);
        submit(body());
        verify(mailer, times(1)).send(any(), any(), any());

        when(repository.countByCreatedAtAfter(any())).thenReturn(20L);
        submit(body());

        verify(mailer, times(1)).send(any(), any(), any()); // still one: the 21st was suppressed
        verify(repository, times(2)).saveAndFlush(any()); // but both were stored
    }

    @Test
    void sendsOneDigestPerWindowWhenSuppressing() throws Exception {
        when(repository.countByCreatedAtAfter(any())).thenReturn(25L);

        submit(body());
        submit(body());
        submit(body());

        // One message per window cannot amplify; without it an attacker silences support entirely.
        verify(mailer, times(1)).sendSuppressionDigest(anyLong());
    }

    @Test
    void storesTheStringThatWasParsedNotASecondDecodeOfTheBytes() throws Exception {
        // The controller decodes once and hands the same String here, so the payload column cannot
        // disagree with the tree the validator cleared. Re-decoding the bytes instead is what let a
        // UTF-16 body pass the NUL walk and then die on the insert.
        String json = body();
        JsonNode root = MAPPER.readTree(json);

        service.submit(root, json, json.getBytes(StandardCharsets.UTF_16LE), IP);

        ArgumentCaptor<ConnectionReportEntity> saved = ArgumentCaptor.captor();
        verify(repository).saveAndFlush(saved.capture());
        assertThat(saved.getValue().getPayload()).isEqualTo(json);
    }

    @Test
    void aFailedDigestIsRetriedRatherThanSilencingTheWindow() throws Exception {
        when(repository.countByCreatedAtAfter(any())).thenReturn(25L);
        doThrow(new EmailDeliveryException("provider down", new RuntimeException()))
                .doNothing()
                .when(mailer)
                .sendSuppressionDigest(anyLong());

        submit(body()); // the digest is attempted and the provider fails
        submit(body()); // one transient failure must not close the window
        submit(body()); // but a delivered digest does

        verify(mailer, times(2)).sendSuppressionDigest(anyLong());
    }

    @Test
    void aFailedSendStillLeavesTheReportStoredAndAccepted() throws Exception {
        doThrow(new EmailDeliveryException("provider down", new RuntimeException()))
                .when(mailer)
                .send(any(), any(), any());

        assertThat(submit(body())).isEqualTo(ID);

        verify(repository).saveAndFlush(any());
    }
}
