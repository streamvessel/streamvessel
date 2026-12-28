package com.streamvessel.be.recording;

import java.time.DateTimeException;
import java.time.ZoneId;
import java.time.ZoneOffset;

/** What every provider's naming shares: one key segment, and a user's zone. */
public final class RecordingNames {

    private RecordingNames() {}

    /** The user's zone, UTC when the provider sent none or one Java does not know. */
    public static ZoneId zone(String timeZone) {
        if (timeZone == null || timeZone.isBlank()) {
            return ZoneOffset.UTC;
        }
        try {
            return ZoneId.of(timeZone);
        } catch (DateTimeException e) {
            return ZoneOffset.UTC;
        }
    }

    /** A host's email or id as one key segment of an archive path; {@code unknown} when there is none. */
    public static String segment(String value) {
        String cleaned =
                value == null ? "" : value.replace('/', '-').replace('\\', '-').strip();
        return cleaned.isEmpty() ? "unknown" : cleaned;
    }

    /**
     * Fit for one key segment: no slash or backslash, no control characters, no runs of space, no
     * leading or trailing dot or space, at most {@code max} code points, never empty.
     */
    public static String sanitize(String value, int max, String fallback) {
        StringBuilder out = new StringBuilder();
        value.codePoints().forEach(cp -> {
            if (cp == '/' || cp == '\\') {
                out.append('-');
            } else if (Character.isISOControl(cp) || Character.getType(cp) == Character.FORMAT) {
                out.append(' ');
            } else {
                out.appendCodePoint(cp);
            }
        });
        String collapsed = out.toString().replaceAll("\\s+", " ").strip();
        if (collapsed.codePointCount(0, collapsed.length()) > max) {
            collapsed =
                    collapsed.substring(0, collapsed.offsetByCodePoints(0, max)).strip();
        }
        collapsed = collapsed.replaceAll("^[. ]+|[. ]+$", "");
        return collapsed.isEmpty() ? fallback : collapsed;
    }
}
