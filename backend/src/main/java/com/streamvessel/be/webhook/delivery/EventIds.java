package com.streamvessel.be.webhook.delivery;

import java.util.UUID;

/** The {@code webhook-id} a target dedupes on. */
public final class EventIds {

    private static final String PREFIX = "evt_";

    private EventIds() {}

    public static String next() {
        return PREFIX + UUID.randomUUID().toString().replace("-", "");
    }
}
