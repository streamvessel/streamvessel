package com.streamvessel.be.service.model;

import java.util.Arrays;
import java.util.Locale;

/** What one page of {@code GET /api/s3/list/page} lists under its path. */
public enum ListMode {
    /** Files and sub-folders directly in the folder, one level. */
    CHILDREN,
    /** Sub-folders directly in the folder only. */
    FOLDERS,
    /** Every object under the folder at any depth, flat, with no folder rows. */
    ALL;

    /** The {@code mode} query value. */
    public String wireName() {
        return name().toLowerCase(Locale.ROOT);
    }

    /** Exact and lower-case only; anything else is an {@link IllegalArgumentException}. */
    public static ListMode fromWireName(String wireName) {
        return Arrays.stream(values())
                .filter(mode -> mode.wireName().equals(wireName))
                .findFirst()
                .orElseThrow(() -> new IllegalArgumentException("mode must be one of "
                        + String.join(
                                ", ",
                                Arrays.stream(values()).map(ListMode::wireName).toList())
                        + "; got " + wireName));
    }
}
