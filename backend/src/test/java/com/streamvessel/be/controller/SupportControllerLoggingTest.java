package com.streamvessel.be.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.streamvessel.be.service.ConnectionReportService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * The storage-failure path is anonymously reachable — a payload jsonb refuses stores no row, so no
 * ceiling ever bounds how often a caller can return — and it was the loudest line in the feature: a
 * full stack trace per request.
 */
class SupportControllerLoggingTest {

    private static final String BODY = """
            {"reportId":"3f1a5c88-3e5a-4c6e-9a1b-2d7e4f8a0b13","schemaVersion":1,
             "contact":{"email":"u@example.com"},"attempts":[]}""";

    private MockMvc mockMvc;
    private Logger logger;
    private Level originalLevel;
    private ListAppender<ILoggingEvent> events;

    @BeforeEach
    void setUp() {
        ConnectionReportService service = mock(ConnectionReportService.class);
        when(service.submit(any(), any(), any(), any())).thenThrow(new DataAccessResourceFailureException("down"));
        mockMvc =
                MockMvcBuilders.standaloneSetup(new SupportController(service)).build();

        events = new ListAppender<>();
        events.start();
        logger = (Logger) LoggerFactory.getLogger(SupportController.class);
        originalLevel = logger.getLevel();
        logger.setLevel(Level.DEBUG);
        logger.addAppender(events);
    }

    @AfterEach
    void detach() {
        logger.detachAppender(events);
        // Logger level is JVM-wide state, not scoped to this instance.
        logger.setLevel(originalLevel);
    }

    @Test
    void logsOneStackTraceAMinuteAndTheRestAtDebug() throws Exception {
        for (int i = 0; i < 3; i++) {
            mockMvc.perform(post("/support/connection-report")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(BODY))
                    .andReturn();
        }

        assertThat(events.list.stream().filter(e -> e.getLevel() == Level.ERROR))
                .hasSize(1);
        assertThat(events.list.stream().filter(e -> e.getLevel() == Level.DEBUG))
                .hasSize(2);
        // The one that is kept is the one with the trace; the throttled lines carry no throwable.
        assertThat(events.list.getFirst().getThrowableProxy()).isNotNull();
    }
}
