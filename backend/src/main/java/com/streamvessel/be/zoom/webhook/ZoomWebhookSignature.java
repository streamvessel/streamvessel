package com.streamvessel.be.zoom.webhook;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Zoom's webhook signature: {@code x-zm-signature} is {@code v0=} and the hex HMAC-SHA256, under
 * the app's secret token, of {@code v0:<x-zm-request-timestamp>:<raw body>}. The comparison is
 * constant-time and a timestamp more than five minutes off is refused, so a captured request
 * cannot be replayed later.
 */
public final class ZoomWebhookSignature {

    static final Duration TOLERANCE = Duration.ofMinutes(5);

    private ZoomWebhookSignature() {}

    public static boolean verify(String secret, String signature, String timestamp, byte[] body, Instant now) {
        if (secret == null || secret.isBlank() || signature == null || timestamp == null || body == null) {
            return false;
        }
        long seconds;
        try {
            seconds = Long.parseLong(timestamp.strip());
        } catch (NumberFormatException e) {
            return false;
        }
        // Zoom sends seconds; a millisecond value is read as such rather than as a far future.
        Instant sent = seconds > 100_000_000_000L ? Instant.ofEpochMilli(seconds) : Instant.ofEpochSecond(seconds);
        if (Duration.between(sent, now).abs().compareTo(TOLERANCE) > 0) {
            return false;
        }
        byte[] prefix = ("v0:" + timestamp.strip() + ":").getBytes(StandardCharsets.UTF_8);
        byte[] message = new byte[prefix.length + body.length];
        System.arraycopy(prefix, 0, message, 0, prefix.length);
        System.arraycopy(body, 0, message, prefix.length, body.length);
        String expected = "v0=" + hmacHex(secret, message);
        return MessageDigest.isEqual(
                expected.getBytes(StandardCharsets.UTF_8), signature.strip().getBytes(StandardCharsets.UTF_8));
    }

    /** {@code endpoint.url_validation}'s answer: the hex HMAC-SHA256 of the plain token. */
    public static String encryptToken(String secret, String plainToken) {
        return hmacHex(secret, plainToken.getBytes(StandardCharsets.UTF_8));
    }

    static String hmacHex(String secret, byte[] message) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal(message));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 is unavailable", e);
        }
    }
}
