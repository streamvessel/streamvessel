package com.streamvessel.be.ee.provider.pickup;

import java.time.Instant;

/**
 * A console session the provider's storage vouches for.
 *
 * @param owner  the provider username the session belongs to
 * @param endsBy the latest the session may end: its verified expiry, capped at the longest a console
 *               session lasts
 */
public record VerifiedConsoleSession(String owner, Instant endsBy) {}
