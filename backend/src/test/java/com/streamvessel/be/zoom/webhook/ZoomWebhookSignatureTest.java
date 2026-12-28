package com.streamvessel.be.zoom.webhook;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import org.junit.jupiter.api.Test;

class ZoomWebhookSignatureTest {

    private static final String SECRET = "webhook-secret";
    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final String TS = String.valueOf(NOW.getEpochSecond());
    private static final byte[] BODY = "{\"event\":\"recording.completed\"}".getBytes(StandardCharsets.UTF_8);

    static String sign(String secret, String timestamp, byte[] body) {
        return "v0="
                + ZoomWebhookSignature.hmacHex(
                        secret,
                        ("v0:" + timestamp + ":" + new String(body, StandardCharsets.UTF_8))
                                .getBytes(StandardCharsets.UTF_8));
    }

    @Test
    void zoomsSignatureVerifies() {
        assertThat(ZoomWebhookSignature.verify(SECRET, sign(SECRET, TS, BODY), TS, BODY, NOW))
                .isTrue();
    }

    // Known answer, computed outside Java: HMAC-SHA256("webhook-secret", "v0:1793440800:<body>").
    @Test
    void theMessageIsV0TimestampAndTheRawBody() {
        String known = "v0=5ac3c9232a28cd68d8959d1c33762bac67a8688633769223c423d5346fb3b0c2";
        assertThat(ZoomWebhookSignature.verify(SECRET, known, "1793440800", BODY, NOW))
                .isTrue();

        byte[] reformatted = "{ \"event\": \"recording.completed\" }".getBytes(StandardCharsets.UTF_8);
        assertThat(ZoomWebhookSignature.verify(SECRET, known, "1793440800", reformatted, NOW))
                .isFalse();
    }

    @Test
    void anotherSecretOrABadHeaderFails() {
        assertThat(ZoomWebhookSignature.verify(SECRET, sign("other", TS, BODY), TS, BODY, NOW))
                .isFalse();
        assertThat(ZoomWebhookSignature.verify(SECRET, null, TS, BODY, NOW)).isFalse();
        assertThat(ZoomWebhookSignature.verify(SECRET, sign(SECRET, TS, BODY), "soon", BODY, NOW))
                .isFalse();
        assertThat(ZoomWebhookSignature.verify("", sign(SECRET, TS, BODY), TS, BODY, NOW))
                .isFalse();
    }

    @Test
    void aTimestampMoreThanFiveMinutesOffFailsEvenWhenSigned() {
        String old = String.valueOf(NOW.minusSeconds(301).getEpochSecond());
        String ahead = String.valueOf(NOW.plusSeconds(301).getEpochSecond());
        String recent = String.valueOf(NOW.minusSeconds(299).getEpochSecond());

        assertThat(ZoomWebhookSignature.verify(SECRET, sign(SECRET, old, BODY), old, BODY, NOW))
                .isFalse();
        assertThat(ZoomWebhookSignature.verify(SECRET, sign(SECRET, ahead, BODY), ahead, BODY, NOW))
                .isFalse();
        assertThat(ZoomWebhookSignature.verify(SECRET, sign(SECRET, recent, BODY), recent, BODY, NOW))
                .isTrue();
    }

    // Known answer, computed outside Java: HMAC-SHA256("abc", "qgg8vlvZRS6UYooatFL8Aw").
    @Test
    void theValidationAnswerIsTheHexHmacOfThePlainToken() {
        assertThat(ZoomWebhookSignature.encryptToken("abc", "qgg8vlvZRS6UYooatFL8Aw"))
                .isEqualTo("82cc421e8e005eac68cc94b8f7c7455c479f16a80d419a789edd29ce1a34fe9a");
    }
}
