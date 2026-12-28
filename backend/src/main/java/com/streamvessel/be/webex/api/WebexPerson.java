package com.streamvessel.be.webex.api;

import java.time.Instant;

/** A Webex person: {@code /people/me} or an entry of {@code /people}. */
public record WebexPerson(
        String id, String email, String displayName, String orgId, String timeZone, Instant created) {}
