package com.streamvessel.be.service.comparison;

/** A difference between two texts that a line diff does not show as changed lines. */
public enum TextDifference {
    /** One side ends its lines with CRLF where the other uses LF. */
    LINE_ENDINGS,
    /** One side ends with a newline and the other does not. */
    TRAILING_NEWLINE,
    /** One side starts with a UTF-8 byte order mark and the other does not. */
    BOM
}
