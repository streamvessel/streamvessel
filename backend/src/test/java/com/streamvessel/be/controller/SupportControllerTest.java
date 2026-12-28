package com.streamvessel.be.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.streamvessel.be.service.ConnectionReportService;
import com.streamvessel.be.service.ReportRejectedException;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * MockMvc is built by hand: Boot 4.1's classpath here has no @AutoConfigureMockMvc, and a
 * standalone setup is what keeps this a controller test rather than a context boot.
 */
class SupportControllerTest {

    private static final String ID = "3f1a5c88-3e5a-4c6e-9a1b-2d7e4f8a0b13";
    private static final String BODY = """
            {"reportId":"%s","schemaVersion":1,"contact":{"email":"u@example.com"},"attempts":[]}""".formatted(ID);

    private ConnectionReportService service;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        service = mock(ConnectionReportService.class);
        mockMvc =
                MockMvcBuilders.standaloneSetup(new SupportController(service)).build();
    }

    @Test
    void acceptsAReportAndEchoesTheClientsId() throws Exception {
        when(service.submit(any(), any(), any(), any())).thenReturn(ID);

        mockMvc.perform(post("/support/connection-report")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(BODY))
                .andExpect(status().isAccepted())
                .andExpect(jsonPath("$.reportId").value(ID));
    }

    @Test
    void rejectsANonJsonContentType() throws Exception {
        // The in-handler check is a security control: without it a cross-site fetch could send
        // text/plain as a CORS simple request, skipping preflight entirely.
        mockMvc.perform(post("/support/connection-report")
                        .contentType(MediaType.TEXT_PLAIN)
                        .content(BODY))
                .andExpect(status().isUnsupportedMediaType())
                // The body matters: 415 must carry the same shape as every other error, which is
                // exactly what a `consumes` mapping could not deliver.
                .andExpect(jsonPath("$.error").value("unsupported_media_type"));

        verify(service, never()).submit(any(), any(), any(), any());
    }

    @Test
    void answersFourFifteenWithTheSameShapeOnAnUnparseableContentTypeHeader() throws Exception {
        // @RequestBody byte[] reads Content-Type during argument resolution, before requireJson's
        // body runs, and an unparseable header fails there as HttpMediaTypeNotSupportedException —
        // a different exception type than requireJson throws, needing its own handler for the shape
        // to stay uniform.
        mockMvc.perform(post("/support/connection-report")
                        .header("Content-Type", "garbage")
                        .content(BODY))
                .andExpect(status().isUnsupportedMediaType())
                .andExpect(jsonPath("$.error").value("unsupported_media_type"));

        verify(service, never()).submit(any(), any(), any(), any());
    }

    @Test
    void answersFourFifteenWhenTheContentTypeHeaderIsAbsentOrBlank() throws Exception {
        // requireJson has no null/blank branch of its own — parseMediaType refuses an empty value
        // before it parses anything, so both fall through the same catch as an unparseable one.
        mockMvc.perform(post("/support/connection-report").content(BODY))
                .andExpect(status().isUnsupportedMediaType())
                .andExpect(jsonPath("$.error").value("unsupported_media_type"));
        mockMvc.perform(post("/support/connection-report")
                        .header("Content-Type", "   ")
                        .content(BODY))
                .andExpect(status().isUnsupportedMediaType())
                .andExpect(jsonPath("$.error").value("unsupported_media_type"));

        verify(service, never()).submit(any(), any(), any(), any());
    }

    @Test
    void answersFourHundredWithTheShortCodeOnAnEnvelopeViolation() throws Exception {
        when(service.submit(any(), any(), any(), any()))
                .thenThrow(new ReportRejectedException(400, "invalid_report_id"));

        mockMvc.perform(post("/support/connection-report")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(BODY))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("invalid_report_id"));
    }

    @Test
    void answersFourTwentyNineWhenRateLimited() throws Exception {
        when(service.submit(any(), any(), any(), any())).thenThrow(new ReportRejectedException(429, "rate_limited"));

        mockMvc.perform(post("/support/connection-report")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(BODY))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.error").value("rate_limited"));
    }

    @Test
    void answersFiveHundredInTheSameShapeWhenTheDatabaseIsUnreachable() throws Exception {
        // WebAdvice is @ModelAttribute-only, so without a local handler this would fall through to
        // Boot's default /error JSON and break the shape the extension logs against.
        when(service.submit(any(), any(), any(), any())).thenThrow(new DataAccessResourceFailureException("down"));

        mockMvc.perform(post("/support/connection-report")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(BODY))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.error").value("internal"));
    }

    @Test
    void answersFourHundredOnAMalformedBody() throws Exception {
        mockMvc.perform(post("/support/connection-report")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{not json"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("invalid_body"));
    }

    @Test
    void answersFourHundredOnAnEmptyBody() throws Exception {
        // Resolved before requireJson runs, as HttpMessageNotReadableException — the third instance
        // of the same fall-through to Boot's default /error JSON, and the same fix.
        mockMvc.perform(post("/support/connection-report").contentType(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("invalid_body"));

        verify(service, never()).submit(any(), any(), any(), any());
    }

    @Test
    void refusesAUtf16BodyRatherThanStoringOneFullOfNuls() throws Exception {
        // Jackson auto-detects the charset, so these bytes used to parse clean and pass the NUL
        // walk on the decoded tree — then reach Postgres as a UTF-8 re-decode full of U+0000 and
        // 500 on the insert, free to trigger and bounded by none of the ceilings.
        mockMvc.perform(post("/support/connection-report")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(BODY.getBytes(StandardCharsets.UTF_16LE)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("invalid_body"));

        verify(service, never()).submit(any(), any(), any(), any());
    }

    @Test
    void refusesABodyThatIsNotValidUtf8() throws Exception {
        byte[] body = new byte[] {'{', '"', 'x', '"', ':', '"', (byte) 0xFF, '"', '}'};

        mockMvc.perform(post("/support/connection-report")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("invalid_body"));

        verify(service, never()).submit(any(), any(), any(), any());
    }

    @Test
    void passesNonAsciiUtf8ThroughIntact() throws Exception {
        // The strict decode must not cost legitimate international content: the string handed to
        // the service is the body verbatim, and the bytes beside it are still the raw ones.
        String json = """
                {"reportId":"%s","schemaVersion":1,"contact":{"email":"u@example.com"},
                 "attempts":[{"error":{"message":"Zoë — échec de connexion 名前 ✓"}}]}""".formatted(ID);
        when(service.submit(any(), any(), any(), any())).thenReturn(ID);

        mockMvc.perform(post("/support/connection-report")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.getBytes(StandardCharsets.UTF_8)))
                .andExpect(status().isAccepted());

        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<byte[]> raw = ArgumentCaptor.forClass(byte[].class);
        verify(service).submit(any(), body.capture(), raw.capture(), any());
        assertThat(body.getValue()).isEqualTo(json);
        assertThat(raw.getValue()).isEqualTo(json.getBytes(StandardCharsets.UTF_8));
    }

    @Test
    void refusesAWildcardContentType() throws Exception {
        // "requires application/json" has to mean it: isCompatibleWith admitted application/* and
        // */* too, which the design document says are refused.
        for (String contentType : new String[] {"application/*", "*/*", "application/xml"}) {
            mockMvc.perform(post("/support/connection-report")
                            .header("Content-Type", contentType)
                            .content(BODY))
                    .andExpect(status().isUnsupportedMediaType())
                    .andExpect(jsonPath("$.error").value("unsupported_media_type"));
        }

        verify(service, never()).submit(any(), any(), any(), any());
    }

    @Test
    void acceptsApplicationJsonWithACharsetParameter() throws Exception {
        when(service.submit(any(), any(), any(), any())).thenReturn(ID);

        mockMvc.perform(post("/support/connection-report")
                        .header("Content-Type", "application/json;charset=UTF-8")
                        .content(BODY))
                .andExpect(status().isAccepted());
    }
}
