package com.streamvessel.be.zoom.api;

import java.time.Instant;

/** The fields of a Zoom user this feature reads. Any of them may be null where Zoom omits it. */
public record ZoomUser(
        String id,
        String email,
        String firstName,
        String lastName,
        String displayName,
        String timezone,
        Instant createdAt,
        String accountId,
        Integer planType) {

    private static final int LICENSED = 2;

    public ZoomUser(
            String id,
            String email,
            String firstName,
            String lastName,
            String displayName,
            String timezone,
            Instant createdAt,
            String accountId) {
        this(id, email, firstName, lastName, displayName, timezone, createdAt, accountId, null);
    }

    /** A licensed (Pro or higher) user; false for Basic and where Zoom does not say. */
    public boolean licensed() {
        return planType != null && planType == LICENSED;
    }

    /** Zoom's id for the user, or {@code fallback} where Zoom omits it or leaves it blank. */
    public String idOr(String fallback) {
        return id != null && !id.isBlank() ? id : fallback;
    }

    /** The name to show: display name, else first and last, else the email. */
    public String name() {
        if (displayName != null && !displayName.isBlank()) {
            return displayName;
        }
        String joined = ((firstName == null ? "" : firstName) + " " + (lastName == null ? "" : lastName)).trim();
        return joined.isEmpty() ? email : joined;
    }
}
