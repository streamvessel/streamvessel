package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.streamvessel.be.repository.ConnectionReportRepository;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Every refusal path here is driveable by an anonymous caller at their own rate, and each must stay
 * visible without becoming its own log-volume problem: one line a minute per condition, the rest at
 * DEBUG. See {@link ConnectionReportServiceTest} for the non-logging behaviour of these paths.
 */
class ConnectionReportServiceLoggingTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Instant NOW = Instant.parse("2026-08-19T10:00:00Z");
    private static final String ID = "3f1a5c88-3e5a-4c6e-9a1b-2d7e4f8a0b13";
    private static final String IP = "203.0.113.5";
    private static final ConnectionReportProperties PROPERTIES = new ConnectionReportProperties(
            "support@streamvessel.test", new ConnectionReportProperties.Report(262144, 16, 5, 200, 20, true));

    private ConnectionReportRepository repository;
    private ConnectionReportMailer mailer;
    private ConnectionReportService service;
    private Logger logger;
    private Level originalLevel;
    private ListAppender<ILoggingEvent> events;

    @BeforeEach
    void setUp() {
        repository = mock(ConnectionReportRepository.class);
        mailer = mock(ConnectionReportMailer.class);
        when(repository.existsByReportId(any())).thenReturn(true);
        service = new ConnectionReportService(
                repository, new ConnectionReportValidator(), mailer, PROPERTIES, Clock.fixed(NOW, ZoneOffset.UTC));

        events = new ListAppender<>();
        events.start();
        logger = (Logger) LoggerFactory.getLogger(ConnectionReportService.class);
        originalLevel = logger.getLevel();
        logger.setLevel(Level.DEBUG);
        logger.addAppender(events);
    }

    @AfterEach
    void detach() {
        logger.detachAppender(events);
        // setLevel is JVM-wide logger state, not scoped to this test instance — leaving it at
        // DEBUG would silently change what any later test in the same JVM captures.
        logger.setLevel(originalLevel);
    }

    private String submit() throws Exception {
        String json = """
                {"reportId":"%s","schemaVersion":1,"contact":{"email":"user@example.com"},
                 "attempts":[{"error":{"name":"NoSuchBucket"}}]}""".formatted(ID);
        JsonNode root = MAPPER.readTree(json);
        return service.submit(root, json, json.getBytes(StandardCharsets.UTF_8), IP);
    }

    @Test
    void repeatedDuplicatesAreAllAcceptedAndWriteNothing_butWarnOnlyOnceAMinute() throws Exception {
        for (int i = 0; i < 3; i++) {
            assertThat(submit()).isEqualTo(ID);
        }

        verify(repository, never()).saveAndFlush(any());
        verify(mailer, never()).send(any(), any(), any());
        // Fixed clock: the first call's CAS wins, so every later call this minute falls to DEBUG.
        assertThat(eventsAt(Level.WARN)).hasSize(1);
        assertThat(eventsAt(Level.DEBUG)).hasSize(2);
    }

    @Test
    void repeatedPerIpRefusalsWarnOnlyOnceAMinute() throws Exception {
        // Same capability as a replay storm — an attacker's own prior traffic — so the same
        // discipline: the line stays, its rate does not follow the attacker's.
        when(repository.existsByReportId(any())).thenReturn(false);
        when(repository.countByClientIpAndCreatedAtAfter(anyString(), any())).thenReturn(5L);

        for (int i = 0; i < 3; i++) {
            assertThatThrownBy(this::submit).isInstanceOf(ReportRejectedException.class);
        }

        assertThat(eventsAt(Level.INFO)).hasSize(1);
        assertThat(eventsAt(Level.DEBUG)).hasSize(2);
    }

    @Test
    void repeatedGlobalRefusalsWarnOnlyOnceAMinute() throws Exception {
        when(repository.existsByReportId(any())).thenReturn(false);
        when(repository.countByCreatedAtAfter(any())).thenReturn(200L);

        for (int i = 0; i < 3; i++) {
            assertThatThrownBy(this::submit).isInstanceOf(ReportRejectedException.class);
        }

        assertThat(eventsAt(Level.WARN)).hasSize(1);
        assertThat(eventsAt(Level.DEBUG)).hasSize(2);
    }

    @Test
    void oneRefusalPathCannotSwallowTheFirstLineOfAnother() throws Exception {
        // A gate per condition, not one shared gate: a replay storm must not hide the first
        // rate-limit line, which is a different signal about a different caller.
        submit();

        when(repository.existsByReportId(any())).thenReturn(false);
        when(repository.countByClientIpAndCreatedAtAfter(anyString(), any())).thenReturn(5L);
        assertThatThrownBy(this::submit).isInstanceOf(ReportRejectedException.class);

        assertThat(eventsAt(Level.WARN)).hasSize(1); // the duplicate
        assertThat(eventsAt(Level.INFO)).hasSize(1); // the per-IP refusal
    }

    private List<String> eventsAt(Level level) {
        return events.list.stream()
                .filter(event -> event.getLevel() == level)
                .map(ILoggingEvent::getFormattedMessage)
                .toList();
    }
}
