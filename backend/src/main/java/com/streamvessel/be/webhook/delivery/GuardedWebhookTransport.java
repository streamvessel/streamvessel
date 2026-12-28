package com.streamvessel.be.webhook.delivery;

import com.streamvessel.be.security.outbound.GuardedHttps.Refused;
import com.streamvessel.be.security.outbound.GuardedHttpsPost;
import com.streamvessel.be.security.outbound.GuardedHttpsPost.Answer;
import java.net.URI;
import java.time.Duration;
import java.util.Map;

/** Deliveries and tests each get their own {@link GuardedHttpsPost}, so a test never waits for a delivery's slot. */
public final class GuardedWebhookTransport implements WebhookTransport {

    static final Duration TEST_TIMEOUT = Duration.ofSeconds(10);
    /** Tests hold request threads; this caps how many a stuck resolver can pile up. */
    private static final int TEST_IN_FLIGHT = 8;

    private final GuardedHttpsPost delivery;
    private final GuardedHttpsPost test;

    public GuardedWebhookTransport(Duration deliveryTimeout, int deliveryInFlight, boolean allowPrivate) {
        this.delivery = new GuardedHttpsPost(deliveryTimeout, deliveryInFlight, allowPrivate);
        this.test = new GuardedHttpsPost(TEST_TIMEOUT, TEST_IN_FLIGHT, allowPrivate);
    }

    @Override
    public Answer post(Purpose purpose, URI uri, Map<String, String> headers, byte[] body) throws Refused {
        return (purpose == Purpose.TEST ? test : delivery).post(uri, headers, body);
    }
}
