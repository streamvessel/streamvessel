package com.streamvessel.be.webhook.delivery;

import com.streamvessel.be.webhook.dto.EventSource;
import java.time.Instant;
import java.util.UUID;
import tools.jackson.databind.json.JsonMapper;

/**
 * A file a watch found new or replaced, or a test sent, as the outbox holds it: everything a
 * delivery says about it except the links, which are made at send time. {@code etag},
 * {@code contentType} and {@code lastModified} may be null when the listing did not say.
 *
 * {@code webhook_event.payload} holds it as {@link #toJson}; the delivery loop reads it back with
 * {@link #fromJson}.
 */
public record ObjectCreatedEvent(
        String id,
        Instant occurredAt,
        UUID subscriptionId,
        UUID connectionId,
        String bucket,
        String key,
        long size,
        String etag,
        String contentType,
        Instant lastModified,
        EventSource source) {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    public String toJson() {
        return JSON.writeValueAsString(this);
    }

    public static ObjectCreatedEvent fromJson(String json) {
        return JSON.readValue(json, ObjectCreatedEvent.class);
    }
}
