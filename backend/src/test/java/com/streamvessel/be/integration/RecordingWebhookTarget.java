package com.streamvessel.be.integration;

import com.streamvessel.be.security.outbound.GuardedHttps;
import com.streamvessel.be.security.outbound.GuardedHttpsPost.Answer;
import com.streamvessel.be.webhook.delivery.WebhookTransport;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Stands in for the outbound guard: keeps every request and answers with the next queued reply,
 * 204 when none is queued.
 */
public class RecordingWebhookTarget implements WebhookTransport {

    public record Request(Purpose purpose, URI uri, Map<String, String> headers, String body) {

        /** What a Standard Webhooks target checks: one {@code v1,} entry is this secret's HMAC. */
        public boolean signedWith(String secret) {
            String expected = "v1,"
                    + hmac(secret, headers.get("webhook-id") + "." + headers.get("webhook-timestamp") + "." + body);
            return List.of(headers.getOrDefault("webhook-signature", "").split(" "))
                    .contains(expected);
        }

        private static String hmac(String secret, String signed) {
            try {
                Mac mac = Mac.getInstance("HmacSHA256");
                mac.init(new SecretKeySpec(
                        Base64.getDecoder().decode(secret.substring("whsec_".length())), "HmacSHA256"));
                return Base64.getEncoder().encodeToString(mac.doFinal(signed.getBytes(StandardCharsets.UTF_8)));
            } catch (GeneralSecurityException failure) {
                throw new IllegalStateException(failure);
            }
        }
    }

    @FunctionalInterface
    private interface Reply {
        Answer answer() throws GuardedHttps.Refused;
    }

    private final List<Request> requests = new ArrayList<>();
    private final Deque<Reply> replies = new ArrayDeque<>();
    private Runnable beforeNextAnswer;

    @Override
    public Answer post(Purpose purpose, URI uri, Map<String, String> headers, byte[] body) throws GuardedHttps.Refused {
        Reply reply;
        Runnable before;
        synchronized (this) {
            requests.add(new Request(purpose, uri, Map.copyOf(headers), new String(body, StandardCharsets.UTF_8)));
            reply = replies.poll();
            before = beforeNextAnswer;
            beforeNextAnswer = null;
        }
        if (before != null) {
            before.run();
        }
        return reply == null ? new Answer(204, new byte[0]) : reply.answer();
    }

    public synchronized void answer(int... statuses) {
        for (int status : statuses) {
            replies.add(() -> new Answer(status, new byte[0]));
        }
    }

    public synchronized void refuse(String reason) {
        replies.add(() -> {
            throw new GuardedHttps.Refused(reason);
        });
    }

    /** The guard had no free slot: nothing reached the target. */
    public synchronized void busy() {
        replies.add(() -> {
            throw new GuardedHttps.Busy("too many requests in progress");
        });
    }

    /** Runs once, after the next request arrives and before it is answered. */
    public synchronized void beforeNextAnswer(Runnable action) {
        beforeNextAnswer = action;
    }

    public synchronized List<Request> requests() {
        return List.copyOf(requests);
    }

    public synchronized Request last() {
        if (requests.isEmpty()) {
            throw new AssertionError("nothing was sent");
        }
        return requests.getLast();
    }

    public synchronized void clear() {
        requests.clear();
        replies.clear();
        beforeNextAnswer = null;
    }
}
