package com.streamvessel.be.webhook.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * Against the vectors Standard Webhooks publishes in its reference libraries' tests:
 * https://github.com/standard-webhooks/standard-webhooks/blob/main/libraries/python/tests/test_webhooks.py
 * ({@code test_sign_function}, and {@code BINARY_PAYLOAD_SIGNATURE} for {@code bytes(range(256))}).
 */
class WebhookSignerTest {

    private static final String SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
    private static final String MSG_ID = "msg_p5jXN8AQM9LWM0D4loKWxJek";
    private static final Instant TIMESTAMP = Instant.ofEpochSecond(1614265330);
    private static final byte[] PAYLOAD = "{\"test\": 2432232314}".getBytes(StandardCharsets.UTF_8);

    @Test
    void signsThePublishedVector() {
        Map<String, String> headers = WebhookSigner.headers(MSG_ID, TIMESTAMP, PAYLOAD, List.of(SECRET));

        assertThat(headers)
                .containsExactly(
                        Map.entry("webhook-id", MSG_ID),
                        Map.entry("webhook-timestamp", "1614265330"),
                        Map.entry("webhook-signature", "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE="));
    }

    @Test
    void signsThePublishedBinaryVector() {
        byte[] binary = new byte[256];
        for (int i = 0; i < binary.length; i++) {
            binary[i] = (byte) i;
        }

        assertThat(WebhookSigner.headers(MSG_ID, TIMESTAMP, binary, List.of(SECRET)))
                .containsEntry("webhook-signature", "v1,sEcZ042G8Crqgxbybb3y0eDxQR3TcfYsk11I1XULhSI=");
    }

    @Test
    void theTimestampIsWholeSeconds() {
        Instant withMillis = TIMESTAMP.plusMillis(999);

        assertThat(WebhookSigner.headers(MSG_ID, withMillis, PAYLOAD, List.of(SECRET)))
                .containsEntry("webhook-timestamp", "1614265330")
                .containsEntry("webhook-signature", "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
    }

    @Test
    void duringARotationSignsWithBothSecretsSpaceSeparatedCurrentFirst() {
        String next = "whsec_" + Base64.getEncoder().encodeToString(new byte[32]);

        String signature = WebhookSigner.headers(MSG_ID, TIMESTAMP, PAYLOAD, List.of(next, SECRET))
                .get("webhook-signature");

        String[] entries = signature.split(" ");
        assertThat(entries).hasSize(2);
        assertThat(entries[0])
                .isEqualTo(WebhookSigner.headers(MSG_ID, TIMESTAMP, PAYLOAD, List.of(next))
                        .get("webhook-signature"));
        assertThat(entries[1]).isEqualTo("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", // the vector's key without its prefix
                "my-own-target-secret-0123456789abcdef",
                "whsec_",
                "whsec_not*base64*at*all*not*base64*at*all",
                ""
            })
    void refusesASecretThatIsNotAWhsecSecret(String secret) {
        assertThatThrownBy(() -> WebhookSigner.headers(MSG_ID, TIMESTAMP, PAYLOAD, List.of(secret)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageNotContaining("*");
    }

    @Test
    void refusesToSignWithNoSecret() {
        assertThatThrownBy(() -> WebhookSigner.headers(MSG_ID, TIMESTAMP, PAYLOAD, List.of()))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
