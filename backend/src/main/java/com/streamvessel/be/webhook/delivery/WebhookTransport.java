package com.streamvessel.be.webhook.delivery;

import com.streamvessel.be.security.outbound.GuardedHttps.Refused;
import com.streamvessel.be.security.outbound.GuardedHttpsPost.Answer;
import java.net.URI;
import java.util.Map;

/** Where a signed request leaves the process; tests put a local target here. */
public interface WebhookTransport {

    /** Picks the timeout: 10 s for a test the user is waiting on, {@code app.automations.delivery.timeout} for a delivery. */
    enum Purpose {
        DELIVERY,
        TEST
    }

    /**
     * @throws Refused when nothing was sent or nothing answered; {@code GuardedHttps.Busy} when the
     *     guard had no slot, which says nothing about the target
     */
    Answer post(Purpose purpose, URI uri, Map<String, String> headers, byte[] body) throws Refused;
}
