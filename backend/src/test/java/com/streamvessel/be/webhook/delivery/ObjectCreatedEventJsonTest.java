package com.streamvessel.be.webhook.delivery;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.webhook.dto.EventSource;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class ObjectCreatedEventJsonTest {

    @Test
    void roundTripsThroughTheOutboxColumn() {
        ObjectCreatedEvent event = new ObjectCreatedEvent(
                "evt_0123456789abcdef0123456789abcdef",
                Instant.parse("2026-11-04T12:00:00Z"),
                UUID.randomUUID(),
                UUID.randomUUID(),
                "media",
                "inbox/invoice-42.pdf",
                182044,
                null,
                null,
                Instant.parse("2026-11-04T11:58:40.123Z"),
                EventSource.SCAN);

        String json = event.toJson();

        assertThat(json).contains("\"source\":\"scan\"").contains("\"occurredAt\":\"2026-11-04T12:00:00Z\"");
        assertThat(ObjectCreatedEvent.fromJson(json)).isEqualTo(event);
    }
}
