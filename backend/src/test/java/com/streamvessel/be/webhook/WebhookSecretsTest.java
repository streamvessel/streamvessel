package com.streamvessel.be.webhook;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.webhook.dto.WebhookErrorCode;
import java.util.Base64;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class WebhookSecretsTest {

    @Test
    void aGeneratedSecretIsAStandardWebhooksSecretOf32Bytes() {
        String secret = WebhookSecrets.generate();

        assertThat(secret).startsWith("whsec_");
        assertThat(Base64.getDecoder().decode(secret.substring("whsec_".length())))
                .hasSize(32);
        assertThat(WebhookSecrets.generate()).isNotEqualTo(secret);
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "Host",
                "content-length",
                "Transfer-Encoding",
                "Connection",
                "webhook-id",
                "Webhook-Timestamp",
                "webhook-signature",
                "Proxy-Authorization",
                "Expect",
                "Upgrade",
                "TE",
                "Trailer",
                "Keep-Alive"
            })
    void aHeaderThatWouldSteerTheRequestIsRefused(String name) {
        assertThatThrownBy(() -> WebhookSecrets.requireAllowedHeader(name))
                .isInstanceOf(WebhookException.class)
                .extracting(e -> ((WebhookException) e).getCode())
                .isEqualTo(WebhookErrorCode.HeaderNotAllowed);
    }

    @ParameterizedTest
    @ValueSource(strings = {"Authorization", "X-Api-Key", "X-N8N-Auth"})
    void aHeaderAReceiverChecksIsAllowed(String name) {
        assertThatCode(() -> WebhookSecrets.requireAllowedHeader(name)).doesNotThrowAnyException();
    }
}
