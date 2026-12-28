package com.streamvessel.be.repository;

import java.util.UUID;

/** How many shares one public link made: a projection of {@link ConnectionShareRepository#countByPublicLinkIds}. */
public record PublicLinkAddCount(UUID publicLinkId, long count) {}
