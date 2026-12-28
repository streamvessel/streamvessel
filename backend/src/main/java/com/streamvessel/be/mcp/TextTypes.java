package com.streamvessel.be.mcp;

import java.util.Set;

/**
 * Whether a content type is text this server may hand back as characters rather than as bytes.
 *
 * One definition, because two entry points ask it — {@code read_object} decides between inlining and
 * a link, and a resource read decides between a text and a base64 blob. A type that counted as text
 * in one and not the other would hand the same object back in two different shapes.
 */
public final class TextTypes {

    private static final Set<String> TEXTUAL =
            Set.of("application/json", "application/xml", "application/yaml", "application/x-yaml", "application/csv");

    private TextTypes() {}

    public static boolean isTextual(String contentType) {
        if (contentType == null) {
            return false;
        }
        String base = contentType.split(";")[0].trim().toLowerCase();
        return base.startsWith("text/") || base.endsWith("+json") || base.endsWith("+xml") || TEXTUAL.contains(base);
    }
}
