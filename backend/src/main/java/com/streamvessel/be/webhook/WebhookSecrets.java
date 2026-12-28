package com.streamvessel.be.webhook;

import com.streamvessel.be.webhook.dto.WebhookErrorCode;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.Locale;
import java.util.Set;

/** Secret and header rules, kept apart from storage so they can be tested alone. */
final class WebhookSecrets {

    /** Standard Webhooks' prefix for a signing secret. */
    static final String PREFIX = "whsec_";

    private static final int SECRET_BYTES = 32;
    private static final SecureRandom RANDOM = new SecureRandom();

    /** Header names that would change how the request is sent, not just describe it. */
    private static final Set<String> REFUSED_HEADERS = Set.of(
            "host",
            "content-length",
            "transfer-encoding",
            "connection",
            "webhook-id",
            "webhook-timestamp",
            "webhook-signature",
            "expect",
            "upgrade",
            "te",
            "trailer",
            "keep-alive");

    private WebhookSecrets() {}

    static String generate() {
        byte[] secret = new byte[SECRET_BYTES];
        RANDOM.nextBytes(secret);
        return PREFIX + Base64.getEncoder().encodeToString(secret);
    }

    static void requireAllowedHeader(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        if (REFUSED_HEADERS.contains(lower) || lower.startsWith("proxy-")) {
            throw new WebhookException(
                    WebhookErrorCode.HeaderNotAllowed, "A " + name + " header can't be set on an automation.");
        }
    }
}
