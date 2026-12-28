package com.streamvessel.be.zoom.webhook;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.zoom.ZoomKind;
import com.streamvessel.be.zoom.ZoomProperties;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class ZoomWebhookControllerTest {

    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final String SECRET = "company-webhook-secret";

    private final ZoomWebhookService service = mock(ZoomWebhookService.class);
    private final ZoomProperties properties = new ZoomProperties(
            new ZoomProperties.App("pid", "psecret", null),
            new ZoomProperties.App("cid", "csecret", SECRET),
            List.of());
    private final MockMvc mvc = MockMvcBuilders.standaloneSetup(
                    new ZoomWebhookController(properties, service, Clock.fixed(NOW, ZoneOffset.UTC)))
            .build();

    private ResultActions send(String kind, String body, String timestamp, String signature) throws Exception {
        return mvc.perform(post("/zoom/webhook/" + kind)
                .contentType(MediaType.APPLICATION_JSON)
                .header("x-zm-request-timestamp", timestamp)
                .header("x-zm-signature", signature)
                .content(body));
    }

    private ResultActions sendSigned(String kind, String body) throws Exception {
        String ts = String.valueOf(NOW.getEpochSecond());
        return send(kind, body, ts, ZoomWebhookSignatureTest.sign(SECRET, ts, body.getBytes(StandardCharsets.UTF_8)));
    }

    @Test
    void urlValidationIsAnsweredWithTheEncryptedToken() throws Exception {
        sendSigned("company", "{\"event\":\"endpoint.url_validation\",\"payload\":{\"plainToken\":\"plain-1\"}}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.plainToken").value("plain-1"))
                .andExpect(jsonPath("$.encryptedToken").value(ZoomWebhookSignature.encryptToken(SECRET, "plain-1")));
        verify(service, never()).handle(any(), any());
    }

    @Test
    void aSignedEventIsHandedOn() throws Exception {
        sendSigned("company", "{\"event\":\"recording.completed\",\"payload\":{\"account_id\":\"acc\"}}")
                .andExpect(status().isOk());
        verify(service).handle(eq(ZoomKind.COMPANY), any());
    }

    @Test
    void aBadSignatureIsRefusedAndNothingHappens() throws Exception {
        send("company", "{\"event\":\"app_deauthorized\"}", String.valueOf(NOW.getEpochSecond()), "v0=deadbeef")
                .andExpect(status().isUnauthorized());
        verify(service, never()).handle(any(), any());
    }

    @Test
    void aStaleTimestampIsRefused() throws Exception {
        String old = String.valueOf(NOW.minusSeconds(600).getEpochSecond());
        String body = "{\"event\":\"app_deauthorized\"}";
        send("company", body, old, ZoomWebhookSignatureTest.sign(SECRET, old, body.getBytes(StandardCharsets.UTF_8)))
                .andExpect(status().isUnauthorized());
        verify(service, never()).handle(any(), any());
    }

    @Test
    void aKindWithNoWebhookSecretOrNoAppIsNotFound() throws Exception {
        sendSigned("personal", "{}").andExpect(status().isNotFound());
        sendSigned("enterprise", "{}").andExpect(status().isNotFound());
    }
}
