package com.streamvessel.be.service.storage;

import java.util.Optional;
import java.util.regex.Pattern;

/**
 * The one rule for a region that may reach a signature, a host, a stored hint or a connection's
 * own region, wherever it came from: letters, digits and inner hyphens, at most 32 characters.
 * A {@code /} or {@code .} would steer a host built from it somewhere else. Mirrors the
 * frontend's {@code PLAIN_REGION} (exposure-probe-url.ts).
 */
public final class PlainRegion {

    private static final Pattern PLAIN = Pattern.compile("^[A-Za-z0-9](?:[A-Za-z0-9-]{0,30}[A-Za-z0-9])?$");

    private PlainRegion() {}

    /** Whether {@code region}, exactly as given, is a plain region name. */
    public static boolean is(String region) {
        return region != null && PLAIN.matcher(region).matches();
    }

    /** {@code region} trimmed, when that is a plain region name. */
    public static Optional<String> of(String region) {
        String trimmed = region.trim();
        return is(trimmed) ? Optional.of(trimmed) : Optional.empty();
    }
}
