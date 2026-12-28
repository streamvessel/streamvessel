package com.streamvessel.be.webhook.dto;

import java.time.Instant;
import java.util.List;

/** {@code GET /api/webhooks/{id}/activity}: the latest 50 rows, newest first. */
public record ActivityResponse(List<ActivityEntry> items) {

    /** @param actor null when the server acted (e.g. turned off after 3 days of failures) */
    public record ActivityEntry(Instant at, ActivityAction action, ActorDto actor) {}
}
