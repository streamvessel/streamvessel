package com.streamvessel.be.webex.webhook;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.webex.WebexProperties;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/** Each connection's events are signed with that connection's own secret, never the server's. */
class WebexWebhookControllerTest {

    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final UUID OTHER = UUID.fromString("22222222-2222-3333-4444-555555555555");
    private static final String SERVER_SECRET = "server-secret";
    private static final byte[] BODY =
            "{\"resource\":\"recordings\",\"event\":\"created\"}".getBytes(StandardCharsets.UTF_8);

    private final WebexWebhookService service = mock(WebexWebhookService.class);
    private final MockMvc mvc = MockMvcBuilders.standaloneSetup(new WebexWebhookController(
                    new WebexProperties("cid", "secret", List.of(), "https://be.test/be/webex/webhook", SERVER_SECRET),
                    service))
            .build();

    private void send(UUID connection, String signature, int expected) throws Exception {
        mvc.perform(post("/webex/webhook")
                        .param("c", connection.toString())
                        .header("X-Spark-Signature", signature)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(BODY))
                .andExpect(status().is(expected));
    }

    @Test
    void anEventSignedWithItsConnectionsSecretIsHandled() throws Exception {
        String secret = WebexWebhookSignature.connectionSecret(SERVER_SECRET, CONNECTION);

        send(CONNECTION, WebexWebhookSignature.hmacHex(secret, BODY), 200);

        verify(service).handle(eq(CONNECTION), any());
    }

    @Test
    void anotherConnectionsSecretOrTheServersOwnIsRefused() throws Exception {
        String other = WebexWebhookSignature.connectionSecret(SERVER_SECRET, OTHER);

        send(CONNECTION, WebexWebhookSignature.hmacHex(other, BODY), 401);
        send(CONNECTION, WebexWebhookSignature.hmacHex(SERVER_SECRET, BODY), 401);

        verify(service, never()).handle(any(), any());
    }
}
