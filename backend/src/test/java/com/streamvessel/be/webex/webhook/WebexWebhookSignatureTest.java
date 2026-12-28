package com.streamvessel.be.webex.webhook;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

class WebexWebhookSignatureTest {

    private static final byte[] BODY = "{\"resource\":\"recordings\"}".getBytes(StandardCharsets.UTF_8);

    @Test
    void theHmacSha1OfTheRawBodyVerifies() {
        String signature = WebexWebhookSignature.hmacHex("s3cret", BODY);

        assertThat(signature).hasSize(40);
        assertThat(WebexWebhookSignature.verify("s3cret", signature, BODY)).isTrue();
        assertThat(WebexWebhookSignature.verify("s3cret", signature.toUpperCase(), BODY))
                .isTrue();
    }

    @Test
    void anythingElseIsRefused() {
        String signature = WebexWebhookSignature.hmacHex("s3cret", BODY);

        assertThat(WebexWebhookSignature.verify("other", signature, BODY)).isFalse();
        assertThat(WebexWebhookSignature.verify("s3cret", signature, "{}".getBytes(StandardCharsets.UTF_8)))
                .isFalse();
        assertThat(WebexWebhookSignature.verify("s3cret", null, BODY)).isFalse();
        assertThat(WebexWebhookSignature.verify("", signature, BODY)).isFalse();
    }
}
