package com.streamvessel.be.webhook.delivery;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.time.Instant;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.StringJoiner;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Signs a delivery per Standard Webhooks (https://www.standardwebhooks.com), symmetric scheme: the
 * {@code webhook-signature} header carries {@code v1,} and the base64 HMAC-SHA256 of
 * {@code id.timestamp.body}, keyed with the bytes of the secret, one entry per secret, space
 * separated. A rotation signs with both the new and the old secret, so a target still holding the
 * old one keeps verifying.
 */
public final class WebhookSigner {

    public static final String ID_HEADER = "webhook-id";
    public static final String TIMESTAMP_HEADER = "webhook-timestamp";
    public static final String SIGNATURE_HEADER = "webhook-signature";

    private static final String SECRET_PREFIX = "whsec_";

    private WebhookSigner() {}

    /**
     * The three headers for one attempt, in the order the spec lists them, signed with each of
     * {@code secrets} (the current one first; during a rotation, the previous one after it).
     *
     * @throws IllegalArgumentException when there is no secret, or one is not a {@code whsec_} secret
     */
    public static Map<String, String> headers(String id, Instant timestamp, byte[] body, List<String> secrets) {
        if (secrets.isEmpty()) {
            throw new IllegalArgumentException("no secret to sign with");
        }
        long seconds = timestamp.getEpochSecond();
        StringJoiner signatures = new StringJoiner(" ");
        for (String secret : secrets) {
            signatures.add(signature(id, seconds, body, key(secret)));
        }
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put(ID_HEADER, id);
        headers.put(TIMESTAMP_HEADER, Long.toString(seconds));
        headers.put(SIGNATURE_HEADER, signatures.toString());
        return headers;
    }

    /** One {@code v1,} entry. */
    private static String signature(String id, long timestamp, byte[] body, byte[] key) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            mac.update((id + "." + timestamp + ".").getBytes(StandardCharsets.UTF_8));
            return "v1," + Base64.getEncoder().encodeToString(mac.doFinal(body));
        } catch (GeneralSecurityException e) {
            // HmacSHA256 is a JDK requirement, and any non-empty key initialises it.
            throw new IllegalStateException(e);
        }
    }

    /**
     * The HMAC key a secret stands for: the bytes after {@code whsec_}, base64-decoded. The API takes
     * secrets in this form only (webhook-api.md), so the target's library reads the same key.
     */
    static byte[] key(String secret) {
        if (secret == null || !secret.startsWith(SECRET_PREFIX)) {
            throw new IllegalArgumentException("not a whsec_ secret");
        }
        byte[] key;
        try {
            key = Base64.getDecoder().decode(secret.substring(SECRET_PREFIX.length()));
        } catch (IllegalArgumentException e) {
            // Not the decoder's message, which quotes a character of the secret.
            throw new IllegalArgumentException("a secret is base64 after whsec_");
        }
        if (key.length == 0) {
            throw new IllegalArgumentException("an empty secret");
        }
        return key;
    }
}
