package com.streamvessel.be.webhook.delivery;

import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.security.outbound.GuardedHttps;
import com.streamvessel.be.security.outbound.GuardedHttpsPost.Answer;
import com.streamvessel.be.webhook.WebhookSubscription;
import com.streamvessel.be.webhook.delivery.WebhookTransport.Purpose;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * Signs and sends one request. Shared by the delivery worker and the test calls, so a test proves
 * exactly what a delivery will send.
 */
@Component
public class WebhookSender {

    static final String USER_AGENT = "StreamVessel-Webhooks/1";
    /** Characters of the target's answer kept for the user to read. */
    static final int ANSWER_EXCERPT = 200;

    private final WebhookTransport transport;
    private final EncryptorService encryptor;
    private final Clock clock;

    public WebhookSender(WebhookTransport transport, EncryptorService encryptor, Clock clock) {
        this.transport = transport;
        this.encryptor = encryptor;
        this.clock = clock;
    }

    /**
     * @param secrets    {@code whsec_} secrets to sign with, current first; empty for no signature
     * @param headerName null for no extra header
     */
    public record Target(String url, List<String> secrets, String headerName, String headerValue) {}

    /**
     * @param statusCode null when nothing answered
     * @param reason     the status's reason and the start of the answer, or why nothing answered
     * @param busy       not attempted, for want of a slot in the guard; not the target's fault
     */
    public record SendResult(Integer statusCode, String reason, long durationMs, boolean busy) {

        public boolean delivered() {
            return statusCode != null && statusCode >= 200 && statusCode < 300;
        }

        public boolean gone() {
            return statusCode != null && statusCode == HttpStatus.GONE.value();
        }
    }

    /** Signs with both secrets during a rotation's overlap. */
    public Target targetOf(WebhookSubscription automation, Instant now) {
        List<String> secrets = new ArrayList<>(2);
        if (automation.isSignatureEnabled() && automation.getSecretEncrypted() != null) {
            secrets.add(decrypt(automation, automation.getSecretEncrypted()));
            if (automation.getPreviousSecretEncrypted() != null
                    && automation.getPreviousSecretUntil() != null
                    && automation.getPreviousSecretUntil().isAfter(now)) {
                secrets.add(decrypt(automation, automation.getPreviousSecretEncrypted()));
            }
        }
        String headerValue =
                automation.getHeaderName() == null ? null : decrypt(automation, automation.getHeaderValueEncrypted());
        return new Target(automation.getTargetUrl(), secrets, automation.getHeaderName(), headerValue);
    }

    /** @throws IllegalArgumentException before anything is sent, when a secret cannot sign */
    public SendResult send(Target target, String eventId, byte[] body, Purpose purpose) {
        Instant now = clock.instant();
        // Case-insensitive, so an extra header the user named Content-Type replaces ours, not doubles it.
        Map<String, String> headers = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
        headers.put("Content-Type", "application/json");
        headers.put("User-Agent", USER_AGENT);
        if (!target.secrets().isEmpty()) {
            headers.putAll(WebhookSigner.headers(eventId, now, body, target.secrets()));
        }
        if (target.headerName() != null) {
            headers.put(target.headerName(), target.headerValue());
        }
        long started = System.nanoTime();
        try {
            Answer answer = transport.post(purpose, URI.create(target.url()), headers, body);
            return new SendResult(
                    answer.status(), describe(answer, secretsSent(target, headers)), millisSince(started), false);
        } catch (GuardedHttps.Busy busy) {
            return new SendResult(null, busy.getMessage(), millisSince(started), true);
        } catch (GuardedHttps.Refused refused) {
            // The guard's reasons name no URL or address, so they are safe to show and to store.
            return new SendResult(null, refused.getMessage(), millisSince(started), false);
        } catch (IllegalArgumentException malformed) {
            return new SendResult(null, "not a valid address", millisSince(started), false);
        }
    }

    /** The extra header's value and each signature, to redact from an echoed answer before it is stored. */
    static List<String> secretsSent(Target target, Map<String, String> headers) {
        List<String> secrets = new ArrayList<>();
        if (target.headerValue() != null && !target.headerValue().isBlank()) {
            secrets.add(target.headerValue());
        }
        String signatures = headers.get(WebhookSigner.SIGNATURE_HEADER);
        if (signatures != null) {
            // One "v1,<mac>" per secret; an echo may carry any of them, so redact the macs alone.
            for (String entry : signatures.split(" ")) {
                secrets.add(entry.substring(entry.indexOf(',') + 1));
            }
        }
        return secrets;
    }

    /**
     * {@code secrets} are redacted before the answer is cut, so a cut can't leave part of one, and
     * after the same whitespace folding as the answer, so a header value with a tab or a trailing
     * space still matches its echo.
     */
    static String describe(Answer answer, List<String> secrets) {
        HttpStatus status = HttpStatus.resolve(answer.status());
        String phrase = status == null ? "HTTP " + answer.status() : status.getReasonPhrase();
        String text = foldWhitespace(new String(answer.body(), StandardCharsets.UTF_8));
        for (String secret : secrets) {
            String folded = foldWhitespace(secret);
            if (!folded.isEmpty()) {
                text = text.replace(folded, "[redacted]");
            }
        }
        if (text.isEmpty()) {
            return phrase;
        }
        return phrase + ": " + (text.length() > ANSWER_EXCERPT ? text.substring(0, ANSWER_EXCERPT) + "…" : text);
    }

    private static String foldWhitespace(String text) {
        return text.replaceAll("[\\p{Cntrl}\\s]+", " ").strip();
    }

    private String decrypt(WebhookSubscription automation, String value) {
        return encryptor.decrypt(value, automation.getSalt());
    }

    private static long millisSince(long startedNanos) {
        return (System.nanoTime() - startedNanos) / 1_000_000;
    }
}
