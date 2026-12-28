package com.streamvessel.be.assistant.versioning.dto;

import java.time.Instant;

/** When the owner was mailed: now, or the earlier date a repeat within 7 days answers. */
public record VersioningRequestSent(Instant sentAt) {}
