package com.streamvessel.be.webex.webhook;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Locale;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Webex's webhook signature: {@code X-Spark-Signature} is the hex HMAC-SHA1 of the raw body under
 * the secret the webhook was registered with, compared in constant time. Webex signs no timestamp,
 * so a captured event can be sent again; all one can do is make a rule due early, which is why the
 * handler does nothing else.
 *
 * Each connection's webhook is registered with a secret of its own, derived from the server's
 * secret and the connection id ({@link #connectionSecret}): Webex shows a webhook's secret to the
 * person who owns it, and a shared one would let them sign events for every other connection.
 */
public final class WebexWebhookSignature {

    private WebexWebhookSignature() {}

    public static boolean verify(String secret, String signature, byte[] body) {
        if (secret == null || secret.isBlank() || signature == null || body == null) {
            return false;
        }
        String expected = hmacHex(secret, body);
        return MessageDigest.isEqual(
                expected.getBytes(StandardCharsets.UTF_8),
                signature.strip().toLowerCase(Locale.ROOT).getBytes(StandardCharsets.UTF_8));
    }

    /** The secret one connection's webhook is registered with: hex HMAC-SHA256 of its id under the server's. */
    public static String connectionSecret(String serverSecret, UUID connectionId) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(serverSecret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal(connectionId.toString().getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 is unavailable", e);
        }
    }

    static String hmacHex(String secret, byte[] message) {
        try {
            // Security: SHA-1 is what Webex signs webhook events with (X-Spark-Signature); as an HMAC
            // it carries none of SHA-1's collision weakness, and nothing here stores or trusts a hash.
            // nosemgrep: java.lang.security.audit.crypto.use-of-sha1.use-of-sha1
            Mac mac = Mac.getInstance("HmacSHA1");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA1"));
            return HexFormat.of().formatHex(mac.doFinal(message));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA1 is unavailable", e);
        }
    }
}
